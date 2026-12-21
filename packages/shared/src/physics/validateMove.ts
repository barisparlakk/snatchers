import { ARENA_CONTRACT, isWallPx, isWallTile } from "../arena/arenaData.js";
import type { ArenaBase, ArenaContract, ArenaRect } from "../arena/types.js";
import { ER_SLOT_TIME_MS } from "../constants.js";
import {
  MAX_MOVES_PER_WINDOW,
  getMaxRollingDistancePx,
  getMaxStepPx,
  getMoveWindowSlots,
} from "./constants.js";
import type {
  BaseAccessState,
  MoveValidationContext,
  MoveValidationResult,
  MoveWindowEntry,
  PointPx,
} from "./types.js";

/**
 * Exact integer square root (`floor(sqrt(n))`) matching Rust's `u32::isqrt`.
 */
export function isqrt(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const target = Math.floor(n);
  let x = Math.floor(Math.sqrt(target));
  while ((x + 1) * (x + 1) <= target) {
    x += 1;
  }
  while (x * x > target) {
    x -= 1;
  }
  return x;
}

export function isPointInRect(pt: PointPx, rect: ArenaRect): boolean {
  return (
    pt.x >= rect.x &&
    pt.x < rect.x + rect.w &&
    pt.y >= rect.y &&
    pt.y < rect.y + rect.h
  );
}

/**
 * Returns true if `pt` lies inside a base — either in `interiorPxRect` or on/past the
 * inward side of `door.line` within `door.pxRect`.
 *
 * Mirrors `packages/shared/map/README.md`:
 * - Top bases (`inwardNormal.y === -1`, `door.line.y1 = 272`): `y <= 272` is inside.
 * - Bottom bases (`inwardNormal.y === 1`, `door.line.y1 = 1008`): `y >= 1008` is inside.
 */
export function isInsideBase(pt: PointPx, base: ArenaBase): boolean {
  if (isPointInRect(pt, base.interiorPxRect)) {
    return true;
  }
  if (!isPointInRect(pt, base.door.pxRect)) {
    return false;
  }
  if (base.door.inwardNormal.y < 0) {
    return pt.y <= base.door.line.y1;
  }
  return pt.y >= base.door.line.y1;
}

/**
 * Returns true when moving from `from` to `to` crosses a base's door line inward
 * (starts outside the base and ends inside it).
 */
export function crossedBaseLineInward(
  from: PointPx,
  to: PointPx,
  base: ArenaBase,
): boolean {
  return !isInsideBase(from, base) && isInsideBase(to, base);
}

export function isBaseLocked(
  state: BaseAccessState | undefined,
  nowSlot?: number,
): boolean {
  if (!state) return false;
  if (state.locked === true) return true;
  if (
    nowSlot !== undefined &&
    state.lockUntilSlot !== undefined &&
    nowSlot < state.lockUntilSlot
  ) {
    return true;
  }
  return false;
}

/**
 * Prunes entries older than `windowSlots` using saturating slot subtraction
 * (`now_slot.saturating_sub(entry.slot) < MOVE_WINDOW_SLOTS`, S-SP1 §5.3).
 */
export function pruneMoveWindow(
  recentMoves: readonly MoveWindowEntry[],
  nowSlot: number,
  windowSlots: number,
): MoveWindowEntry[] {
  const active: MoveWindowEntry[] = [];
  for (const entry of recentMoves) {
    const ageSlots = Math.max(0, nowSlot - entry.slot);
    if (ageSlots < windowSlots) {
      active.push(entry);
    }
  }
  return active;
}

/**
 * Returns the updated rolling move window after an accepted move from `from` to `to`.
 * Intended for reuse by netcode (B-07) and bots (B-15).
 */
export function recordAcceptedMove(
  recentMoves: readonly MoveWindowEntry[],
  nowSlot: number,
  from: PointPx,
  to: PointPx,
  windowSlots: number = getMoveWindowSlots(ER_SLOT_TIME_MS),
): MoveWindowEntry[] {
  const active = pruneMoveWindow(recentMoves, nowSlot, windowSlots);
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  active.push({
    slot: nowSlot,
    distPx: isqrt(dx * dx + dy * dy),
  });
  return active;
}

function isPlayerStunned(ctx: MoveValidationContext, nowSlot?: number): boolean {
  if (ctx.stunned === true) return true;
  if (
    nowSlot !== undefined &&
    ctx.stunnedUntilSlot !== undefined &&
    nowSlot < ctx.stunnedUntilSlot
  ) {
    return true;
  }
  return false;
}

/**
 * Exact integer port of the onchain `crosses_wall` helper
 * (`programs/snatchers/src/instructions/move_player.rs`).
 *
 * Rejects segments whose midpoint falls in a wall when longer than one tile, or
 * diagonal tile transitions that enter a wall tile first (or hit the corner tie).
 */
export function crossesWall(
  from: PointPx,
  to: PointPx,
  distSq: number,
  arena: ArenaContract = ARENA_CONTRACT,
): boolean {
  const tile = arena.tileSize;
  if (distSq > tile * tile) {
    const midpointX = Math.floor((from.x + to.x) / 2);
    const midpointY = Math.floor((from.y + to.y) / 2);
    return isWallPx(midpointX, midpointY, arena);
  }

  const fromX = Math.floor(from.x / tile);
  const fromY = Math.floor(from.y / tile);
  const toX = Math.floor(to.x / tile);
  const toY = Math.floor(to.y / tile);
  if (fromX === toX || fromY === toY) {
    return false;
  }

  // At most one boundary on each axis. Check the tile entered first when crossing
  // diagonally, including both adjacent tiles if the segment hits the corner.
  const xBoundary = Math.max(fromX, toX) * tile;
  const yBoundary = Math.max(fromY, toY) * tile;
  const xCrossing = Math.abs(from.x - xBoundary) * Math.abs(from.y - to.y);
  const yCrossing = Math.abs(from.y - yBoundary) * Math.abs(from.x - to.x);
  return (
    (xCrossing <= yCrossing && isWallTile(toX, fromY, arena)) ||
    (yCrossing <= xCrossing && isWallTile(fromX, toY, arena))
  );
}

/**
 * Pure, deterministic move validator mirroring the onchain `move(x, y)` instruction
 * (docs/ARCHITECTURE.md §4, docs/GAME_DESIGN.md §4 & §9, and spike S-SP1 §5).
 *
 * Uses integer pixel coordinates (`u16` in the program) and squared integer Euclidean distance.
 * Shared by local movement (B-06), netcode prediction (B-07), and bots (B-15).
 */
export function validateMove(
  from: PointPx,
  to: PointPx,
  ctx: MoveValidationContext = {},
): MoveValidationResult {
  const arena = ctx.arena ?? ARENA_CONTRACT;
  const carrying = ctx.carrying === true;
  const nowSlot = ctx.nowSlot ?? ctx.rateLimit?.nowSlot;

  // 1. Stunned players cannot move at all
  if (isPlayerStunned(ctx, nowSlot)) {
    return { ok: false, reason: "Stunned" };
  }

  // Require finite integer coordinates (program takes u16)
  if (
    !Number.isInteger(from.x) ||
    !Number.isInteger(from.y) ||
    !Number.isInteger(to.x) ||
    !Number.isInteger(to.y)
  ) {
    return { ok: false, reason: "InWall" };
  }

  // 2. Destination static wall bitmap & world bounds check
  if (
    to.x < 0 ||
    to.y < 0 ||
    to.x >= arena.widthPx ||
    to.y >= arena.heightPx ||
    isWallPx(to.x, to.y, arena)
  ) {
    return { ok: false, reason: "InWall" };
  }

  // 3. Max single-step distance (integer squared Euclidean distance; S-SP1 §5.2)
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distSq = dx * dx + dy * dy;
  const maxStep = getMaxStepPx(carrying);
  if (distSq > maxStep * maxStep) {
    return { ok: false, reason: "TooFast" };
  }

  // 4. Segment wall-corner crossing check (mirrors program's `crosses_wall`)
  if (crossesWall(from, to, distSq, arena)) {
    return { ok: false, reason: "InWall" };
  }

  // 5. Dynamic locked rival base & inactive empty base check
  //    Own base is always enterable when active; intruders already inside when a lock
  //    starts are not trapped and may maneuver inside and exit, but cannot re-enter.
  if (ctx.bases && ctx.bases.length > 0) {
    let baseStateByIndex: Map<number, BaseAccessState> | null = null;
    for (const base of arena.bases) {
      if (!crossedBaseLineInward(from, to, base)) {
        continue;
      }
      if (!baseStateByIndex) {
        baseStateByIndex = new Map<number, BaseAccessState>();
        for (const st of ctx.bases) {
          baseStateByIndex.set(st.baseIndex, st);
        }
      }
      const state = baseStateByIndex.get(base.index);
      const isActive = state?.active !== false;
      const isOwnBase =
        ctx.playerBaseIndex !== undefined &&
        ctx.playerBaseIndex !== null &&
        base.index === ctx.playerBaseIndex;

      if (!isActive || (!isOwnBase && isBaseLocked(state, nowSlot))) {
        return { ok: false, reason: "DoorLocked" };
      }
    }
  }

  // 6. Optional S-SP1 §5.3 rolling 1.0 s move-count & distance budget
  if (ctx.rateLimit) {
    const { rateLimit } = ctx;
    const windowSlots =
      rateLimit.windowSlots ??
      getMoveWindowSlots(rateLimit.msPerSlot ?? ER_SLOT_TIME_MS);
    const maxMoves = rateLimit.maxMovesPerWindow ?? MAX_MOVES_PER_WINDOW;
    const active = pruneMoveWindow(rateLimit.recentMoves, rateLimit.nowSlot, windowSlots);

    if (active.length + 1 > maxMoves) {
      return { ok: false, reason: "TooFast" };
    }

    let rollingDist = isqrt(distSq);
    for (const entry of active) {
      rollingDist += entry.distPx;
    }
    const maxRollingDist = getMaxRollingDistancePx(carrying);
    if (rollingDist > maxRollingDist) {
      return { ok: false, reason: "TooFast" };
    }
  }

  return { ok: true };
}
