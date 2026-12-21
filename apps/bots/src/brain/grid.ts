import {
  ARENA_CONTRACT,
  isWallTile,
  type ArenaContract,
  type ArenaTile,
  type PointPx,
} from "shared";

export interface ArenaGrid {
  readonly arena: ArenaContract;
  readonly widthTiles: number;
  readonly heightTiles: number;
  readonly tileSize: number;
  readonly tileCount: number;
  /** 1 for static wall, 0 for statically walkable. */
  readonly staticBlocked: Uint8Array;
  /** Base index (0..5) if the tile is a base door tile, else -1. */
  readonly doorTileToBase: Int8Array;
  /** Base index (0..5) if the tile is inside a base interior, else -1. */
  readonly interiorTileToBase: Int8Array;
  /** Door tile indices for each base slot. */
  readonly baseDoorTileIndices: readonly (readonly number[])[];
  /** Point one tile outside each base door center (plaza side). */
  readonly baseOuterThresholdPx: readonly PointPx[];
  /** Point one tile inside each base door center (interior side). */
  readonly baseInnerThresholdPx: readonly PointPx[];
}

const gridCache = new WeakMap<ArenaContract, ArenaGrid>();

export function buildArenaGrid(arena: ArenaContract = ARENA_CONTRACT): ArenaGrid {
  const { widthTiles, heightTiles, tileSize } = arena;
  const tileCount = widthTiles * heightTiles;
  const staticBlocked = new Uint8Array(tileCount);
  const doorTileToBase = new Int8Array(tileCount).fill(-1);
  const interiorTileToBase = new Int8Array(tileCount).fill(-1);

  for (let ty = 0; ty < heightTiles; ty += 1) {
    const rowOffset = ty * widthTiles;
    for (let tx = 0; tx < widthTiles; tx += 1) {
      if (isWallTile(tx, ty, arena)) {
        staticBlocked[rowOffset + tx] = 1;
      }
    }
  }

  const baseDoorTileIndices: number[][] = [];
  const baseOuterThresholdPx: PointPx[] = [];
  const baseInnerThresholdPx: PointPx[] = [];

  for (const base of arena.bases) {
    const doorIndices: number[] = [];
    for (const tile of base.door.tiles) {
      const idx = tile.y * widthTiles + tile.x;
      doorTileToBase[idx] = base.index;
      doorIndices.push(idx);
    }
    baseDoorTileIndices[base.index] = doorIndices;

    const { x, y, w, h } = base.interiorTileRect;
    for (let ty = y; ty < y + h; ty += 1) {
      const rowOffset = ty * widthTiles;
      for (let tx = x; tx < x + w; tx += 1) {
        interiorTileToBase[rowOffset + tx] = base.index;
      }
    }

    const doorCenterX = Math.round((base.door.line.x1 + base.door.line.x2) / 2);
    const doorCenterY = Math.round((base.door.line.y1 + base.door.line.y2) / 2);
    const normalY = base.door.inwardNormal.y;
    baseOuterThresholdPx[base.index] = {
      x: doorCenterX,
      y: doorCenterY - normalY * tileSize,
    };
    baseInnerThresholdPx[base.index] = {
      x: doorCenterX,
      y: doorCenterY + normalY * tileSize,
    };
  }

  return {
    arena,
    widthTiles,
    heightTiles,
    tileSize,
    tileCount,
    staticBlocked,
    doorTileToBase,
    interiorTileToBase,
    baseDoorTileIndices,
    baseOuterThresholdPx,
    baseInnerThresholdPx,
  };
}

export function getArenaGrid(arena: ArenaContract = ARENA_CONTRACT): ArenaGrid {
  const cached = gridCache.get(arena);
  if (cached) {
    return cached;
  }
  const built = buildArenaGrid(arena);
  gridCache.set(arena, built);
  return built;
}

export function tileIndex(grid: ArenaGrid, tx: number, ty: number): number {
  return ty * grid.widthTiles + tx;
}

export function pxToTile(grid: ArenaGrid, pt: PointPx): ArenaTile {
  return {
    x: Math.floor(pt.x / grid.tileSize),
    y: Math.floor(pt.y / grid.tileSize),
  };
}

export function tileToCenterPx(grid: ArenaGrid, tx: number, ty: number): PointPx {
  const half = grid.tileSize >> 1;
  return {
    x: tx * grid.tileSize + half,
    y: ty * grid.tileSize + half,
  };
}

export function encodeBlockedBases(bases?: readonly number[]): number {
  if (!bases || bases.length === 0) {
    return 0;
  }
  let mask = 0;
  for (const baseIdx of bases) {
    if (baseIdx >= 0 && baseIdx < 30) {
      mask |= 1 << baseIdx;
    }
  }
  return mask;
}

export function isStaticWalkableTile(
  grid: ArenaGrid,
  tx: number,
  ty: number,
): boolean {
  if (tx < 0 || ty < 0 || tx >= grid.widthTiles || ty >= grid.heightTiles) {
    return false;
  }
  return grid.staticBlocked[ty * grid.widthTiles + tx] === 0;
}

export function isTileBlocked(
  grid: ArenaGrid,
  tx: number,
  ty: number,
  blockedBasesMask = 0,
): boolean {
  if (tx < 0 || ty < 0 || tx >= grid.widthTiles || ty >= grid.heightTiles) {
    return true;
  }
  const idx = ty * grid.widthTiles + tx;
  if (grid.staticBlocked[idx] === 1) {
    return true;
  }
  if (blockedBasesMask !== 0) {
    const doorBase = grid.doorTileToBase[idx]!;
    if (doorBase >= 0 && (blockedBasesMask & (1 << doorBase)) !== 0) {
      return true;
    }
    const interiorBase = grid.interiorTileToBase[idx]!;
    if (interiorBase >= 0 && (blockedBasesMask & (1 << interiorBase)) !== 0) {
      return true;
    }
  }
  return false;
}

/**
 * Snaps an out-of-bounds or blocked tile coordinate to the nearest walkable tile.
 * Deterministic tie-breaking: minimum squared Euclidean tile distance, then lower y, then lower x.
 */
export function snapToNearestFreeTile(
  grid: ArenaGrid,
  rawTx: number,
  rawTy: number,
  blockedBasesMask = 0,
): ArenaTile | null {
  const cx = Math.max(0, Math.min(grid.widthTiles - 1, rawTx));
  const cy = Math.max(0, Math.min(grid.heightTiles - 1, rawTy));

  if (!isTileBlocked(grid, cx, cy, blockedBasesMask)) {
    return { x: cx, y: cy };
  }

  const maxRadius = Math.max(grid.widthTiles, grid.heightTiles);
  let bestDistSq = Number.POSITIVE_INFINITY;
  let bestX = -1;
  let bestY = -1;

  for (let r = 1; r <= maxRadius; r += 1) {
    // Once the closest possible tile on the next ring exceeds bestDistSq, stop.
    if (r * r > bestDistSq) {
      break;
    }
    const minY = Math.max(0, cy - r);
    const maxY = Math.min(grid.heightTiles - 1, cy + r);
    const minX = Math.max(0, cx - r);
    const maxX = Math.min(grid.widthTiles - 1, cx + r);

    for (let ty = minY; ty <= maxY; ty += 1) {
      const onVertEdge = ty === cy - r || ty === cy + r;
      for (let tx = minX; tx <= maxX; tx += 1) {
        if (!onVertEdge && tx !== cx - r && tx !== cx + r) {
          continue;
        }
        if (isTileBlocked(grid, tx, ty, blockedBasesMask)) {
          continue;
        }
        const dx = tx - cx;
        const dy = ty - cy;
        const dSq = dx * dx + dy * dy;
        if (
          dSq < bestDistSq ||
          (dSq === bestDistSq && (ty < bestY || (ty === bestY && tx < bestX)))
        ) {
          bestDistSq = dSq;
          bestX = tx;
          bestY = ty;
        }
      }
    }
  }

  if (bestX < 0) {
    return null;
  }
  return { x: bestX, y: bestY };
}

/**
 * Checks a single ray using supercover grid traversal (stepping across tile boundaries
 * and requiring both adjacent tiles to be clear whenever passing through a tile corner).
 */
function rayClearOnGrid(
  grid: ArenaGrid,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  blockedBasesMask: number,
): boolean {
  const tile = grid.tileSize;
  let tx = Math.floor(x0 / tile);
  let ty = Math.floor(y0 / tile);
  const endTx = Math.floor(x1 / tile);
  const endTy = Math.floor(y1 / tile);

  if (isTileBlocked(grid, tx, ty, blockedBasesMask)) {
    return false;
  }
  if (tx === endTx && ty === endTy) {
    return true;
  }

  const dx = x1 - x0;
  const dy = y1 - y0;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(tile / dx) : Number.POSITIVE_INFINITY;
  const tDeltaY = stepY !== 0 ? Math.abs(tile / dy) : Number.POSITIVE_INFINITY;

  const nextBoundaryX = stepX > 0 ? (tx + 1) * tile : tx * tile;
  const nextBoundaryY = stepY > 0 ? (ty + 1) * tile : ty * tile;

  let tMaxX =
    stepX !== 0 ? Math.abs((nextBoundaryX - x0) / dx) : Number.POSITIVE_INFINITY;
  let tMaxY =
    stepY !== 0 ? Math.abs((nextBoundaryY - y0) / dy) : Number.POSITIVE_INFINITY;

  const maxSteps = grid.widthTiles + grid.heightTiles + 4;
  for (let steps = 0; steps < maxSteps; steps += 1) {
    if (tx === endTx && ty === endTy) {
      return true;
    }

    const diff = tMaxX - tMaxY;
    if (Math.abs(diff) <= 1e-9) {
      // Exact corner pass: require both orthogonal neighbors and diagonal target to be clear.
      const nextTx = tx + stepX;
      const nextTy = ty + stepY;
      if (
        isTileBlocked(grid, nextTx, ty, blockedBasesMask) ||
        isTileBlocked(grid, tx, nextTy, blockedBasesMask) ||
        isTileBlocked(grid, nextTx, nextTy, blockedBasesMask)
      ) {
        return false;
      }
      tx = nextTx;
      ty = nextTy;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (diff < 0) {
      tx += stepX;
      tMaxX += tDeltaX;
      if (isTileBlocked(grid, tx, ty, blockedBasesMask)) {
        return false;
      }
    } else {
      ty += stepY;
      tMaxY += tDeltaY;
      if (isTileBlocked(grid, tx, ty, blockedBasesMask)) {
        return false;
      }
    }
  }

  return false;
}

const LOS_CLEARANCE_PX = 4;

/**
 * Conservative line-of-sight test between two world pixel coordinates.
 * Tests the center ray plus two parallel rays offset perpendicularly so smoothed
 * paths never graze wall corners where integer steering steps could clip `crossesWall`.
 */
export function hasLineOfSight(
  grid: ArenaGrid,
  from: PointPx,
  to: PointPx,
  blockedBasesMask = 0,
): boolean {
  if (!rayClearOnGrid(grid, from.x, from.y, to.x, to.y, blockedBasesMask)) {
    return false;
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len <= 1e-6) {
    return true;
  }
  const nx = (-dy / len) * LOS_CLEARANCE_PX;
  const ny = (dx / len) * LOS_CLEARANCE_PX;
  return (
    rayClearOnGrid(
      grid,
      from.x + nx,
      from.y + ny,
      to.x + nx,
      to.y + ny,
      blockedBasesMask,
    ) &&
    rayClearOnGrid(
      grid,
      from.x - nx,
      from.y - ny,
      to.x - nx,
      to.y - ny,
      blockedBasesMask,
    )
  );
}
