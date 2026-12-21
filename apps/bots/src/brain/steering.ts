import {
  ARENA_CONTRACT,
  CLIENT_SEND_RATE_HZ,
  ER_SLOT_TIME_MS,
  MAX_MOVES_PER_WINDOW,
  getMaxRollingDistancePx,
  getMaxStepPx,
  getMoveSpeedPxPerSec,
  getMoveWindowSlots,
  isqrt,
  pruneMoveWindow,
  validateMove,
  type BaseAccessState,
  type MoveRejectReason,
  type MoveValidationContext,
  type MoveWindowEntry,
  type PointPx,
} from "shared";
import type { WorldView } from "./types.js";

export interface SteerOptions {
  /** Override nominal step size per tick (defaults to speed / CLIENT_SEND_RATE_HZ = 20 or 15 px). */
  readonly nominalStepPx?: number;
}

export type SteerResult =
  | {
      readonly kind: "move";
      readonly to: PointPx;
      readonly usedFallback: boolean;
      readonly needsRepath: boolean;
      readonly blockedReason: MoveRejectReason | null;
    }
  | {
      readonly kind: "arrived";
      readonly needsRepath: false;
    }
  | {
      readonly kind: "blocked";
      readonly reason: MoveRejectReason;
      readonly needsRepath: boolean;
    };

/**
 * Builds a `MoveValidationContext` from a `WorldView` and rolling move history.
 */
export function buildMoveValidationContext(
  view: WorldView,
  recentMoves: readonly MoveWindowEntry[] = view.me.recentMoves ?? [],
): MoveValidationContext {
  const bases: BaseAccessState[] = view.bases.map((b) => ({
    baseIndex: b.seat,
    active: b.active ?? true,
    lockUntilSlot: b.lockUntilSlot,
  }));

  return {
    playerBaseIndex: view.me.seat,
    carrying: view.me.carrying !== null,
    stunnedUntilSlot: view.me.stunnedUntilSlot,
    nowSlot: view.slot,
    bases,
    rateLimit: {
      nowSlot: view.slot,
      recentMoves,
      msPerSlot: view.msPerSlot,
    },
    arena: ARENA_CONTRACT,
  };
}

function computeRemainingStepCap(
  ctx: MoveValidationContext,
  nominalStepPx?: number,
): { readonly stepCap: number; readonly rateLimited: boolean } {
  const carrying = ctx.carrying === true;
  const maxStep = getMaxStepPx(carrying);
  const defaultNominal = Math.floor(
    getMoveSpeedPxPerSec(carrying) / CLIENT_SEND_RATE_HZ,
  );
  let stepCap = Math.min(
    maxStep,
    nominalStepPx !== undefined && nominalStepPx > 0
      ? Math.floor(nominalStepPx)
      : defaultNominal,
  );

  if (ctx.rateLimit) {
    const { rateLimit } = ctx;
    const windowSlots =
      rateLimit.windowSlots ??
      getMoveWindowSlots(rateLimit.msPerSlot ?? ER_SLOT_TIME_MS);
    const maxMoves = rateLimit.maxMovesPerWindow ?? MAX_MOVES_PER_WINDOW;
    const active = pruneMoveWindow(
      rateLimit.recentMoves,
      rateLimit.nowSlot,
      windowSlots,
    );

    if (active.length + 1 > maxMoves) {
      return { stepCap: 0, rateLimited: true };
    }

    let usedDist = 0;
    for (const entry of active) {
      usedDist += entry.distPx;
    }
    const maxRollingDist = getMaxRollingDistancePx(carrying);
    const remainingDist = maxRollingDist - usedDist;
    if (remainingDist <= 0) {
      return { stepCap: 0, rateLimited: true };
    }
    stepCap = Math.min(stepCap, remainingDist);
  }

  return { stepCap, rateLimited: false };
}

function clampStraightCandidate(
  from: PointPx,
  dx: number,
  dy: number,
  stepCap: number,
): PointPx {
  const distSq = dx * dx + dy * dy;
  if (distSq <= stepCap * stepCap && isqrt(distSq) <= stepCap) {
    return { x: from.x + dx, y: from.y + dy };
  }
  const dist = Math.hypot(dx, dy);
  const scale = stepCap / dist;
  let sx = Math.round(dx * scale);
  let sy = Math.round(dy * scale);
  if (sx * sx + sy * sy > stepCap * stepCap || isqrt(sx * sx + sy * sy) > stepCap) {
    sx = Math.trunc(dx * scale);
    sy = Math.trunc(dy * scale);
  }
  // Ensure we still step at least 1 px if stepCap >= 1 and target is non-zero
  if (sx === 0 && sy === 0 && stepCap >= 1) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      sx = dx > 0 ? 1 : -1;
    } else {
      sy = dy > 0 ? 1 : -1;
    }
  }
  return { x: from.x + sx, y: from.y + sy };
}

function findFurthestValidAxisStep(
  from: PointPx,
  axis: "x" | "y",
  delta: number,
  stepCap: number,
  ctx: MoveValidationContext,
): PointPx | null {
  const sign = delta > 0 ? 1 : delta < 0 ? -1 : 0;
  const maxD = Math.min(Math.abs(delta), stepCap);
  if (sign === 0 || maxD <= 0) {
    return null;
  }

  const makePoint = (d: number): PointPx =>
    axis === "x"
      ? { x: from.x + sign * d, y: from.y }
      : { x: from.x, y: from.y + sign * d };

  // Fast path: full axis step works
  const fullPt = makePoint(maxD);
  if (validateMove(from, fullPt, ctx).ok) {
    return fullPt;
  }

  // Binary search if a 1 px step is valid (normal wall/door approach)
  const onePt = makePoint(1);
  if (validateMove(from, onePt, ctx).ok) {
    let lo = 1;
    let hi = maxD - 1;
    let best = 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (validateMove(from, makePoint(mid), ctx).ok) {
        best = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return makePoint(best);
  }

  // Edge case: `from` may start inside a wall tile — probe descending lengths to find an exit.
  for (let d = maxD - 1; d >= 2; d -= 1) {
    const pt = makePoint(d);
    if (validateMove(from, pt, ctx).ok) {
      return pt;
    }
  }
  return null;
}

function findBestFallback(
  from: PointPx,
  waypoint: PointPx,
  dx: number,
  dy: number,
  stepCap: number,
  ctx: MoveValidationContext,
): PointPx | null {
  const candidates: PointPx[] = [];

  // 1. Axis-aligned fallbacks toward waypoint
  const xSlide = findFurthestValidAxisStep(from, "x", dx, stepCap, ctx);
  if (xSlide) candidates.push(xSlide);
  const ySlide = findFurthestValidAxisStep(from, "y", dy, stepCap, ctx);
  if (ySlide) candidates.push(ySlide);

  // 2. Half and quarter straight steps (e.g. approaching a wall or avoiding diagonal corner clip)
  for (const frac of [0.5, 0.25]) {
    const subCap = Math.floor(stepCap * frac);
    if (subCap >= 1) {
      const pt = clampStraightCandidate(from, dx, dy, subCap);
      if ((pt.x !== from.x || pt.y !== from.y) && validateMove(from, pt, ctx).ok) {
        candidates.push(pt);
      }
    }
  }

  // 3. If waypoint is strictly axis-aligned and blocked straight ahead, try small perpendicular nudges
  if (candidates.length === 0 && stepCap >= 4) {
    const nudge = Math.min(8, stepCap);
    if (dx === 0) {
      const right = findFurthestValidAxisStep(from, "x", nudge, stepCap, ctx);
      if (right) candidates.push(right);
      const left = findFurthestValidAxisStep(from, "x", -nudge, stepCap, ctx);
      if (left) candidates.push(left);
    } else if (dy === 0) {
      const down = findFurthestValidAxisStep(from, "y", nudge, stepCap, ctx);
      if (down) candidates.push(down);
      const up = findFurthestValidAxisStep(from, "y", -nudge, stepCap, ctx);
      if (up) candidates.push(up);
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  // Pick candidate minimizing remaining squared distance to waypoint; tie-break by larger step, then x, then y.
  let best = candidates[0]!;
  let bestRemSq =
    (waypoint.x - best.x) * (waypoint.x - best.x) +
    (waypoint.y - best.y) * (waypoint.y - best.y);
  let bestStepSq =
    (best.x - from.x) * (best.x - from.x) + (best.y - from.y) * (best.y - from.y);

  for (let i = 1; i < candidates.length; i += 1) {
    const c = candidates[i]!;
    const remSq =
      (waypoint.x - c.x) * (waypoint.x - c.x) +
      (waypoint.y - c.y) * (waypoint.y - c.y);
    const stepSq =
      (c.x - from.x) * (c.x - from.x) + (c.y - from.y) * (c.y - from.y);
    if (
      remSq < bestRemSq ||
      (remSq === bestRemSq &&
        (stepSq > bestStepSq ||
          (stepSq === bestStepSq && (c.x < best.x || (c.x === best.x && c.y < best.y)))))
    ) {
      best = c;
      bestRemSq = remSq;
      bestStepSq = stepSq;
    }
  }

  return best;
}

/**
 * Computes one validated integer pixel move step from `from` toward `waypoint`.
 * Guarantees that any returned `{ kind: "move", to }` passes `validateMove(from, to, ctx)`.
 */
export function steerToward(
  from: PointPx,
  waypoint: PointPx,
  ctx: MoveValidationContext,
  options?: SteerOptions,
): SteerResult {
  const fromInt: PointPx = { x: Math.trunc(from.x), y: Math.trunc(from.y) };
  const targetInt: PointPx = {
    x: Math.round(waypoint.x),
    y: Math.round(waypoint.y),
  };

  if (fromInt.x !== from.x || fromInt.y !== from.y) {
    // Non-integer `from` would always be rejected by `validateMove`.
    return { kind: "blocked", reason: "InWall", needsRepath: true };
  }

  // Check stun upfront
  const nowSlot = ctx.nowSlot ?? ctx.rateLimit?.nowSlot;
  if (
    ctx.stunned === true ||
    (nowSlot !== undefined &&
      ctx.stunnedUntilSlot !== undefined &&
      nowSlot < ctx.stunnedUntilSlot)
  ) {
    return { kind: "blocked", reason: "Stunned", needsRepath: false };
  }

  const dx = targetInt.x - fromInt.x;
  const dy = targetInt.y - fromInt.y;
  if (dx === 0 && dy === 0) {
    return { kind: "arrived", needsRepath: false };
  }

  const { stepCap, rateLimited } = computeRemainingStepCap(
    ctx,
    options?.nominalStepPx,
  );
  if (rateLimited || stepCap <= 0) {
    return { kind: "blocked", reason: "TooFast", needsRepath: false };
  }

  // 1. Try direct straight step toward waypoint
  const straight = clampStraightCandidate(fromInt, dx, dy, stepCap);
  if (straight.x !== fromInt.x || straight.y !== fromInt.y) {
    const res = validateMove(fromInt, straight, ctx);
    if (res.ok) {
      return {
        kind: "move",
        to: straight,
        usedFallback: false,
        needsRepath: false,
        blockedReason: null,
      };
    }

    if (res.reason === "Stunned" || res.reason === "TooFast") {
      return { kind: "blocked", reason: res.reason, needsRepath: false };
    }

    // 2. Straight step hit InWall or DoorLocked -> try axis-aligned / shorter fallbacks
    const fallback = findBestFallback(fromInt, targetInt, dx, dy, stepCap, ctx);
    if (fallback && validateMove(fromInt, fallback, ctx).ok) {
      const movedSq =
        (fallback.x - fromInt.x) * (fallback.x - fromInt.x) +
        (fallback.y - fromInt.y) * (fallback.y - fromInt.y);
      const beforeDist = Math.hypot(targetInt.x - fromInt.x, targetInt.y - fromInt.y);
      const afterDist = Math.hypot(targetInt.x - fallback.x, targetInt.y - fallback.y);
      const progressPx = beforeDist - afterDist;
      const needsRepath =
        res.reason === "DoorLocked" || movedSq < 16 || progressPx < 4;
      return {
        kind: "move",
        to: fallback,
        usedFallback: true,
        needsRepath,
        blockedReason: res.reason,
      };
    }

    return {
      kind: "blocked",
      reason: res.reason,
      needsRepath: true,
    };
  }

  return { kind: "arrived", needsRepath: false };
}
