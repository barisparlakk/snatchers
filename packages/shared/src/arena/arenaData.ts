import rawArena from "shared/map/arena.json" with { type: "json" };
import {
  BASE_SLOT_COUNT,
  GRID_HEIGHT_TILES,
  GRID_WIDTH_TILES,
  TILE_SIZE_PX,
  WORLD_HEIGHT_PX,
  WORLD_WIDTH_PX,
} from "../constants.js";
import type { ArenaContract, ArenaPx } from "./types.js";

export const ARENA_CONTRACT: ArenaContract = rawArena as unknown as ArenaContract;

export function assertArenaMatchesSharedConfig(arena: ArenaContract = ARENA_CONTRACT): void {
  if (
    arena.widthPx !== WORLD_WIDTH_PX ||
    arena.heightPx !== WORLD_HEIGHT_PX ||
    arena.tileSize !== TILE_SIZE_PX ||
    arena.widthTiles !== GRID_WIDTH_TILES ||
    arena.heightTiles !== GRID_HEIGHT_TILES ||
    arena.bases.length !== BASE_SLOT_COUNT
  ) {
    throw new Error("Arena map contract disagrees with shared game-config constants");
  }
}

export function isWallTile(
  tx: number,
  ty: number,
  arena: ArenaContract = ARENA_CONTRACT,
): boolean {
  if (tx < 0 || ty < 0 || tx >= arena.widthTiles || ty >= arena.heightTiles) {
    return true;
  }
  const idx = ty * arena.widthTiles + tx;
  const byte = arena.wallBitmap.bytes[idx >> 3] ?? 0;
  return ((byte >> (idx & 7)) & 1) === 1;
}

export function isWallPx(
  x: number,
  y: number,
  arena: ArenaContract = ARENA_CONTRACT,
): boolean {
  const tx = Math.floor(x / arena.tileSize);
  const ty = Math.floor(y / arena.tileSize);
  return isWallTile(tx, ty, arena);
}

export function clampToWorld(
  x: number,
  y: number,
  margin = 0,
  arena: ArenaContract = ARENA_CONTRACT,
): ArenaPx {
  const minX = margin;
  const minY = margin;
  const maxX = Math.max(minX, arena.widthPx - margin);
  const maxY = Math.max(minY, arena.heightPx - margin);
  return {
    x: Math.min(maxX, Math.max(minX, x)),
    y: Math.min(maxY, Math.max(minY, y)),
  };
}
