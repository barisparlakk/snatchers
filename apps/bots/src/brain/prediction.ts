import {
  CLIENT_SEND_RATE_HZ,
  getMoveSpeedPxPerSec,
  getMoveWindowSlots,
  isqrt,
  pruneMoveWindow,
  recordAcceptedMove,
  type MoveValidationContext,
  type MoveWindowEntry,
  type PointPx,
} from "shared";
import { buildMoveValidationContext } from "./steering.js";
import type { Rejection, WorldView } from "./types.js";

const INITIAL_RTT_TICKS = 3; // Safe default (~delay 2) before first move echo arrives
const MAX_MEASURED_RTT_TICKS = 20;
const INITIAL_LOST_MOVE_TIMEOUT_TICKS = 14;
const LOSS_STEP_BASE_PX = 15; // 2 * 15 = 30 <= MAX_STEP_PX (32): absorbs single dropped move
const LOSS_STEP_CARRYING_PX = 11; // 2 * 11 = 22 <= MAX_STEP_CARRYING_PX (24): absorbs single dropped move
const LOSS_ADAPT_DURATION_TICKS = 900;

export interface PendingMove {
  readonly from: PointPx;
  readonly to: PointPx;
  readonly distPx: number;
  readonly sentTick: number;
}

export type ReconcileResult =
  | { readonly status: "stale" }
  | { readonly status: "diverged"; readonly position: PointPx }
  | { readonly status: "settling"; readonly position: PointPx }
  | { readonly status: "queue_full"; readonly position: PointPx }
  | { readonly status: "ready"; readonly position: PointPx };

export interface MovePredictor {
  /**
   * Reconciles incoming `view` against pending predicted moves.
   * Returns `"stale"` for out-of-order views (`view.slot < lastViewSlot`) without
   * mutating internal state.
   */
  reconcile(view: WorldView, tickCount: number): ReconcileResult;
  /** Records an emitted move intent in the pending queue and internal rolling history. */
  recordMove(
    from: PointPx,
    to: PointPx,
    view: WorldView,
    tickCount: number,
  ): void;
  /** Handles a move rejection (`TooFast`, `InWall`, `DoorLocked`, `StaleMove`, `Stunned`). */
  onMoveRejected(
    to: PointPx,
    rejection: Rejection,
    view: WorldView,
    tickCount: number,
  ): void;
  /** Clears all pending moves (e.g. on stun or unexpected carry loss). */
  resetPending(): void;
  /** Builds a `MoveValidationContext` aligned to the predicted server slot and rolling window. */
  buildEffectiveMoveContext(
    view: WorldView,
    tickCount: number,
    carrying: boolean,
  ): MoveValidationContext;
  /** Returns nominal step size per tick (full speed normally; drop-absorbing step during packet loss). */
  getNominalStepPx(carrying: boolean, tickCount: number): number;
  /** Consumes one backoff tick if the predictor is cooling down after a rate-limit TooFast. */
  consumeBackoff(): boolean;
  /** Smoothed measured one-way view delay in ticks (`0..20`). */
  getMeasuredDelayTicks(): number;
  /** Smoothed measured move send-to-echo RTT in ticks (`1..20`). */
  getMeasuredRttTicks(): number;
  /** Dynamic max pending move queue length derived from measured delay. */
  getMaxPendingMoves(): number;
  /** Dynamic in-flight action debounce window derived from measured delay. */
  getActionDebounceTicks(): number;
  /** Current number of unconfirmed pending moves. */
  getPendingCount(): number;
  /** Last accepted monotonic view slot (`-1` before first view). */
  getLastViewSlot(): number;
}

export function createMovePredictor(): MovePredictor {
  let pendingMoves: PendingMove[] = [];
  let internalRecentMoves: MoveWindowEntry[] = [];
  let lastViewSlot = -1;
  let lastAuthPos: PointPx | null = null;
  let measuredRttTicks = INITIAL_RTT_TICKS;
  let hasMeasuredRtt = false;
  let backoffTicks = 0;
  // Wait for in-flight pipeline to drain after TooFast/divergence clear so stale views don't cascade
  let settleUntilTick = -1;
  // Adaptive packet-loss step sizing when repeated lost-move TooFast rejections occur
  let recentPendingTooFastTicks: number[] = [];
  let lossModeUntilTick = -1;

  const getMeasuredDelayTicks = (): number => {
    return Math.max(0, Math.min(MAX_MEASURED_RTT_TICKS, measuredRttTicks - 1));
  };

  const getMaxPendingMoves = (): number => {
    return Math.min(MAX_MEASURED_RTT_TICKS, Math.ceil(measuredRttTicks) + 2);
  };

  const getActionDebounceTicks = (): number => {
    return Math.min(MAX_MEASURED_RTT_TICKS + 2, Math.ceil(measuredRttTicks) + 2);
  };

  const getLostMoveTimeoutTicks = (): number => {
    if (!hasMeasuredRtt) {
      return INITIAL_LOST_MOVE_TIMEOUT_TICKS;
    }
    // At zero delay (RTT ~= 1), a non-dropped move echoes on the very next tick (age === 1).
    if (measuredRttTicks <= 1.15) {
      return 1;
    }
    return Math.min(MAX_MEASURED_RTT_TICKS + 4, Math.ceil(measuredRttTicks) + 3);
  };

  const updateRttSample = (sampleTicks: number): void => {
    const clamped = Math.max(1, Math.min(MAX_MEASURED_RTT_TICKS, sampleTicks));
    if (!hasMeasuredRtt) {
      measuredRttTicks = clamped;
      hasMeasuredRtt = true;
      return;
    }
    const alpha = clamped > measuredRttTicks ? 0.5 : 0.25;
    measuredRttTicks = Math.max(
      1,
      Math.min(
        MAX_MEASURED_RTT_TICKS,
        measuredRttTicks + alpha * (clamped - measuredRttTicks),
      ),
    );
  };

  const reconcile = (view: WorldView, tickCount: number): ReconcileResult => {
    // A2: Ignore out-of-order views without mutating any state.
    if (lastViewSlot >= 0 && view.slot < lastViewSlot) {
      return { status: "stale" };
    }
    lastViewSlot = view.slot;

    const authPos = view.me.position;
    const authPosChanged =
      lastAuthPos === null ||
      lastAuthPos.x !== authPos.x ||
      lastAuthPos.y !== authPos.y;
    lastAuthPos = authPos;

    // Wait for in-flight pipeline to drain after a queue clear before stepping from authPos
    if (tickCount < settleUntilTick) {
      pendingMoves = [];
      return { status: "settling", position: authPos };
    }

    if (pendingMoves.length === 0) {
      return { status: "ready", position: authPos };
    }

    // Check if authPos echoes any pending move's endpoint.
    for (let i = 0; i < pendingMoves.length; i += 1) {
      const m = pendingMoves[i]!;
      if (m.to.x === authPos.x && m.to.y === authPos.y) {
        // Only measure RTT from genuine position-changing echoes of the head move (avoids false RTT=1 on revisits).
        if (authPosChanged && i === 0) {
          updateRttSample(Math.max(1, tickCount - m.sentTick));
        }
        pendingMoves = pendingMoves.slice(i + 1);
        const pos =
          pendingMoves.length > 0
            ? pendingMoves[pendingMoves.length - 1]!.to
            : authPos;
        if (pendingMoves.length >= getMaxPendingMoves()) {
          return { status: "queue_full", position: pos };
        }
        return { status: "ready", position: pos };
      }
    }

    const oldest = pendingMoves[0]!;
    if (oldest.from.x === authPos.x && oldest.from.y === authPos.y) {
      const age = tickCount - oldest.sentTick;
      // A1: Lost-move timeout — clear queue when measured delay + margin passed with no progress.
      if (age >= getLostMoveTimeoutTicks()) {
        pendingMoves = [];
        return { status: "ready", position: authPos };
      }
      const pos = pendingMoves[pendingMoves.length - 1]!.to;
      // A3: When queue is full, idle without resetting to the view's position.
      if (pendingMoves.length >= getMaxPendingMoves()) {
        return { status: "queue_full", position: pos };
      }
      return { status: "ready", position: pos };
    }

    // A2: Real divergence (view matches neither oldest.from nor any pending.to).
    // Clear queue and signal caller to idle (and let delayed pipeline settle if delay > 0).
    pendingMoves = [];
    const settleTicks = Math.floor(getMeasuredDelayTicks());
    if (settleTicks > 0) {
      settleUntilTick = Math.max(settleUntilTick, tickCount + settleTicks);
    }
    return { status: "diverged", position: authPos };
  };

  const computeSlotsPerTick = (msPerSlot: number): number => {
    return Math.max(1, Math.round(1000 / CLIENT_SEND_RATE_HZ / msPerSlot));
  };

  const computeEffectiveSlot = (view: WorldView): number => {
    const slotsPerTick = computeSlotsPerTick(view.msPerSlot);
    // Conservative floor so we never prune rolling-window entries earlier than the server does
    const delayTicks = Math.floor(getMeasuredDelayTicks());
    return view.slot + delayTicks * slotsPerTick;
  };

  const buildEffectiveMoveContext = (
    view: WorldView,
    tickCount: number,
    carrying: boolean,
  ): MoveValidationContext => {
    const slotsPerTick = computeSlotsPerTick(view.msPerSlot);
    const windowSlots = getMoveWindowSlots(view.msPerSlot);
    const effectiveSlot = computeEffectiveSlot(view);

    let recentMoves: readonly MoveWindowEntry[];
    if (view.me.recentMoves !== undefined) {
      const base = pruneMoveWindow(view.me.recentMoves, effectiveSlot, windowSlots);
      if (pendingMoves.length === 0) {
        recentMoves = base;
      } else {
        let maxViewMoveSlot = -1;
        for (const entry of base) {
          if (entry.slot > maxViewMoveSlot) {
            maxViewMoveSlot = entry.slot;
          }
        }
        const combined = base.slice();
        for (const pm of pendingMoves) {
          const pmSlot = effectiveSlot - (tickCount - pm.sentTick) * slotsPerTick;
          if (pmSlot > maxViewMoveSlot) {
            combined.push({ slot: pmSlot, distPx: pm.distPx });
          }
        }
        recentMoves = pruneMoveWindow(combined, effectiveSlot, windowSlots);
      }
    } else {
      internalRecentMoves = pruneMoveWindow(
        internalRecentMoves,
        effectiveSlot,
        windowSlots,
      );
      recentMoves = internalRecentMoves;
    }

    const baseCtx = buildMoveValidationContext(view, recentMoves);
    return {
      ...baseCtx,
      carrying,
      nowSlot: effectiveSlot,
      rateLimit: baseCtx.rateLimit
        ? { ...baseCtx.rateLimit, nowSlot: effectiveSlot }
        : undefined,
    };
  };

  const getNominalStepPx = (carrying: boolean, tickCount: number): number => {
    if (tickCount < lossModeUntilTick) {
      return carrying ? LOSS_STEP_CARRYING_PX : LOSS_STEP_BASE_PX;
    }
    return Math.floor(getMoveSpeedPxPerSec(carrying) / CLIENT_SEND_RATE_HZ);
  };

  const recordMove = (
    from: PointPx,
    to: PointPx,
    view: WorldView,
    tickCount: number,
  ): void => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distPx = isqrt(dx * dx + dy * dy);
    pendingMoves.push({
      from,
      to,
      distPx,
      sentTick: tickCount,
    });

    if (view.me.recentMoves === undefined) {
      const windowSlots = getMoveWindowSlots(view.msPerSlot);
      const effectiveSlot = computeEffectiveSlot(view);
      internalRecentMoves = recordAcceptedMove(
        internalRecentMoves,
        effectiveSlot,
        from,
        to,
        windowSlots,
      );
    }
  };

  const onMoveRejected = (
    to: PointPx,
    rejection: Rejection,
    view: WorldView,
    tickCount: number,
  ): void => {
    if (
      rejection !== "TooFast" &&
      view.me.recentMoves === undefined &&
      internalRecentMoves.length > 0
    ) {
      internalRecentMoves = internalRecentMoves.slice(0, -1);
    }

    if (rejection === "TooFast") {
      // A1: On TooFast while moves are pending, assume a predecessor was lost, clear the queue,
      // and wait for any delayed pipeline to settle so stale echoes do not cascade.
      if (pendingMoves.length > 0) {
        pendingMoves = [];
        const delayTicks = Math.ceil(getMeasuredDelayTicks());
        if (delayTicks > 0) {
          settleUntilTick = Math.max(
            settleUntilTick,
            tickCount + Math.ceil(measuredRttTicks) + 1,
          );
        }
        // Detect sustained packet loss and switch to drop-absorbing step size
        recentPendingTooFastTicks = recentPendingTooFastTicks.filter(
          (t) => tickCount - t <= 120,
        );
        recentPendingTooFastTicks.push(tickCount);
        if (recentPendingTooFastTicks.length >= 2) {
          lossModeUntilTick = Math.max(
            lossModeUntilTick,
            tickCount + LOSS_ADAPT_DURATION_TICKS,
          );
        }
      } else {
        backoffTicks = Math.max(backoffTicks, 2);
      }
      return;
    }

    if (rejection === "StaleMove" || rejection === "Stunned") {
      pendingMoves = [];
      return;
    }

    // InWall / DoorLocked / other: truncate from the rejected move onward so earlier accepted moves stay intact.
    for (let i = pendingMoves.length - 1; i >= 0; i -= 1) {
      const pm = pendingMoves[i]!;
      if (pm.to.x === to.x && pm.to.y === to.y) {
        pendingMoves = pendingMoves.slice(0, i);
        return;
      }
    }
    pendingMoves = [];
  };

  const resetPending = (): void => {
    pendingMoves = [];
  };

  const consumeBackoff = (): boolean => {
    if (backoffTicks > 0) {
      backoffTicks -= 1;
      return true;
    }
    return false;
  };

  return {
    reconcile,
    recordMove,
    onMoveRejected,
    resetPending,
    buildEffectiveMoveContext,
    getNominalStepPx,
    consumeBackoff,
    getMeasuredDelayTicks,
    getMeasuredRttTicks: () => measuredRttTicks,
    getMaxPendingMoves,
    getActionDebounceTicks,
    getPendingCount: () => pendingMoves.length,
    getLastViewSlot: () => lastViewSlot,
  };
}
