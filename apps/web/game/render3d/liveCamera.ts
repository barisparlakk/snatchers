import { BASE_SPEED_PX_PER_SEC } from "shared";
import type {
  ArenaContract,
  ArenaPx,
  BaseRenderState,
  PlayerRenderState,
} from "../render/types";
import type { Arena3DQuality } from "./Arena3DController";

export const FREE_PAN_SPEED_MULTIPLIER = 1.8;
export const FREE_PAN_SPEED_PX_PER_SEC =
  BASE_SPEED_PX_PER_SEC * FREE_PAN_SPEED_MULTIPLIER;

// Matches CameraRig's edge clamping margins so free-pan never creates an
// unresponsive dead-zone when reversing direction at the arena perimeter.
export const CAMERA_PAN_MARGIN_X_TILES = 4;
export const CAMERA_PAN_MARGIN_Y_TILES = 3.5;

const MAX_PAN_DELTA_MS = 100;

export interface CameraBoundsPx {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export interface BaseLockSnapshot {
  readonly baseIndex: number;
  readonly locked: boolean;
}

/**
 * Computes the arena-clamped camera target bounds in world pixels.
 */
export function computeCameraBoundsPx(
  arena: ArenaContract,
  marginXTiles: number = CAMERA_PAN_MARGIN_X_TILES,
  marginYTiles: number = CAMERA_PAN_MARGIN_Y_TILES,
): CameraBoundsPx {
  const safeMarginX = Number.isFinite(marginXTiles) ? Math.max(0, marginXTiles) : 0;
  const safeMarginY = Number.isFinite(marginYTiles) ? Math.max(0, marginYTiles) : 0;
  const padX = Math.min(safeMarginX * arena.tileSize, arena.widthPx / 2);
  const padY = Math.min(safeMarginY * arena.tileSize, arena.heightPx / 2);

  return {
    minX: padX,
    maxX: arena.widthPx - padX,
    minY: padY,
    maxY: arena.heightPx - padY,
  };
}

/**
 * Clamps a world-pixel camera focus point to the given arena bounds.
 */
export function clampCameraPx(pos: ArenaPx, bounds: CameraBoundsPx): ArenaPx {
  const fallbackX = (bounds.minX + bounds.maxX) / 2;
  const fallbackY = (bounds.minY + bounds.maxY) / 2;
  const x = Number.isFinite(pos.x) ? pos.x : fallbackX;
  const y = Number.isFinite(pos.y) ? pos.y : fallbackY;

  return {
    x: Math.min(bounds.maxX, Math.max(bounds.minX, x)),
    y: Math.min(bounds.maxY, Math.max(bounds.minY, y)),
  };
}

/**
 * Returns the center of the central plaza in world pixels.
 */
export function getPlazaCenterPx(arena: ArenaContract): ArenaPx {
  return {
    x: arena.plaza.pxRect.x + arena.plaza.pxRect.w / 2,
    y: arena.plaza.pxRect.y + arena.plaza.pxRect.h / 2,
  };
}

/**
 * Advances a free-pan camera focus point by `moveVec` over `deltaMs` at
 * `BASE_SPEED_PX_PER_SEC * 1.8` px/s (clamped to the arena).
 */
export function stepFreeCameraPan(
  currentPx: ArenaPx,
  moveVec: { readonly x: number; readonly y: number },
  deltaMs: number,
  arena: ArenaContract,
  speedPxPerSec: number = FREE_PAN_SPEED_PX_PER_SEC,
): ArenaPx {
  const bounds = computeCameraBoundsPx(arena);
  if (!Number.isFinite(deltaMs) || deltaMs <= 0) {
    return clampCameraPx(currentPx, bounds);
  }

  const clampedDeltaMs = Math.min(MAX_PAN_DELTA_MS, deltaMs);
  const dtSec = clampedDeltaMs / 1000;
  const mx = Number.isFinite(moveVec.x) ? moveVec.x : 0;
  const my = Number.isFinite(moveVec.y) ? moveVec.y : 0;
  const safeSpeed = Number.isFinite(speedPxPerSec) && speedPxPerSec > 0 ? speedPxPerSec : 0;
  const stepPx = safeSpeed * dtSec;

  return clampCameraPx(
    {
      x: currentPx.x + mx * stepPx,
      y: currentPx.y + my * stepPx,
    },
    bounds,
  );
}

/**
 * Normalizes a player render list so `isLocal` reflects `localPlayerId` when set.
 * When `localPlayerId` is `null` and `explicitlyCleared` is true, no player is flagged local;
 * otherwise each player's own `isLocal` flag is preserved.
 */
export function resolvePlayersWithLocal(
  players: readonly PlayerRenderState[],
  localPlayerId: string | null,
  explicitlyCleared = false,
): readonly PlayerRenderState[] {
  return players.map((player) => {
    const isLocal =
      localPlayerId !== null
        ? player.id === localPlayerId
        : explicitlyCleared
          ? false
          : player.isLocal === true;
    return {
      ...player,
      isLocal,
    };
  });
}

/**
 * Finds the currently active local player in a resolved snapshot.
 */
export function resolveLocalPlayer(
  players: readonly PlayerRenderState[],
): PlayerRenderState | null {
  for (const player of players) {
    if (player.isLocal === true) {
      return player;
    }
  }
  return null;
}

/**
 * Computes per-base lock flags in arena base order from either live `BaseRenderState`
 * entries or a single default locked base index (used in diorama mode).
 */
export function resolveBaseLockStates(
  arena: ArenaContract,
  liveStates: ReadonlyMap<number, BaseRenderState> | null,
  defaultLockedBaseIndex: number | null,
): readonly BaseLockSnapshot[] {
  return arena.bases.map((base) => {
    if (liveStates !== null) {
      const state = liveStates.get(base.index);
      const locked = Boolean(
        state && state.active !== false && (state.lockRemainingMs ?? 0) > 0,
      );
      return { baseIndex: base.index, locked };
    }
    return {
      baseIndex: base.index,
      locked: defaultLockedBaseIndex !== null && base.index === defaultLockedBaseIndex,
    };
  });
}

/**
 * Resolves 3D renderer quality on `/play/[room]`:
 * `"low"` when `?q=low` or the primary pointer is coarse (touch devices), else `"high"`.
 */
export function resolvePlayQuality(
  search: string,
  isCoarsePointer: boolean,
): Arena3DQuality {
  const params = new URLSearchParams(search);
  if (params.get("q") === "low" || isCoarsePointer) {
    return "low";
  }
  return "high";
}
