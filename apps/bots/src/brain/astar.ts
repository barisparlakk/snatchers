import { ARENA_CONTRACT, isInsideBase, type ArenaTile, type PointPx } from "shared";
import {
  encodeBlockedBases,
  getArenaGrid,
  hasLineOfSight,
  isTileBlocked,
  pxToTile,
  snapToNearestFreeTile,
  tileIndex,
  tileToCenterPx,
  type ArenaGrid,
} from "./grid.js";

const COST_ORTHOGONAL = 1000;
const COST_DIAGONAL = 1414;
const COST_DIAG_EXTRA = COST_DIAGONAL - COST_ORTHOGONAL;

// Fixed deterministic neighbor order: 4 cardinal, then 4 diagonal.
const DIR_DX = [1, -1, 0, 0, 1, 1, -1, -1] as const;
const DIR_DY = [0, 0, 1, -1, 1, -1, 1, -1] as const;
const DIR_COST = [
  COST_ORTHOGONAL,
  COST_ORTHOGONAL,
  COST_ORTHOGONAL,
  COST_ORTHOGONAL,
  COST_DIAGONAL,
  COST_DIAGONAL,
  COST_DIAGONAL,
  COST_DIAGONAL,
] as const;

export interface PathOptions {
  readonly grid?: ArenaGrid;
  /** Base indices (0..5) whose doors/interiors cannot be entered. */
  readonly blockedBases?: readonly number[];
  /** Bitmask alternative to `blockedBases` (bit `i` = base `i` blocked). */
  readonly blockedBasesMask?: number;
  /**
   * When true (default), if `start` is already inside a blocked base (e.g., locked
   * while an intruder was inside), allow exiting through that base's door.
   */
  readonly allowExitFromStartBase?: boolean;
  /** Smooth tile path into line-of-sight tile-center waypoints (default true). */
  readonly smooth?: boolean;
}

export interface PathResult {
  readonly tiles: readonly ArenaTile[];
  readonly waypoints: readonly PointPx[];
  readonly distancePx: number;
}

export interface AStarPlanner {
  findPath(startPx: PointPx, goalPx: PointPx, options?: Omit<PathOptions, "grid">): PathResult | null;
}

function octileHeuristic(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax > bx ? ax - bx : bx - ax;
  const dy = ay > by ? ay - by : by - ay;
  return dx > dy
    ? COST_ORTHOGONAL * dx + COST_DIAG_EXTRA * dy
    : COST_ORTHOGONAL * dy + COST_DIAG_EXTRA * dx;
}

function smoothTilePath(
  grid: ArenaGrid,
  tiles: readonly ArenaTile[],
  blockedBasesMask: number,
  startTileBlocked: boolean,
): PointPx[] {
  const n = tiles.length;
  if (n === 0) {
    return [];
  }
  const centers: PointPx[] = new Array<PointPx>(n);
  for (let i = 0; i < n; i += 1) {
    const t = tiles[i]!;
    centers[i] = tileToCenterPx(grid, t.x, t.y);
  }
  if (n <= 2) {
    return centers;
  }

  const waypoints: PointPx[] = [centers[0]!];
  let anchor = 0;

  // If the start tile sits on a dynamically blocked door tile (e.g., outside half of a locked
  // door), step to tile[1] first before running LOS string-pulling.
  if (startTileBlocked && n > 1) {
    waypoints.push(centers[1]!);
    anchor = 1;
  }

  while (anchor < n - 1) {
    let furthest = anchor + 1;
    for (let probe = n - 1; probe > anchor + 1; probe -= 1) {
      if (hasLineOfSight(grid, centers[anchor]!, centers[probe]!, blockedBasesMask)) {
        furthest = probe;
        break;
      }
    }
    waypoints.push(centers[furthest]!);
    anchor = furthest;
  }

  return waypoints;
}

function polylineLengthPx(points: readonly PointPx[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

export function createAStarPlanner(grid: ArenaGrid = getArenaGrid(ARENA_CONTRACT)): AStarPlanner {
  const { widthTiles, heightTiles, tileCount, arena } = grid;

  // Preallocated scratch buffers — reused across searches with generation stamps.
  const gScore = new Int32Array(tileCount);
  const parent = new Int32Array(tileCount);
  const seenStamp = new Int32Array(tileCount);
  const closedStamp = new Int32Array(tileCount);

  // Flat binary min-heap storing (f, h, nodeIdx) with deterministic tie-breaking.
  const heapCap = tileCount * 4;
  const heapNode = new Int32Array(heapCap);
  const heapF = new Int32Array(heapCap);
  const heapH = new Int32Array(heapCap);
  let heapSize = 0;
  let stamp = 0;

  const heapLess = (a: number, b: number): boolean => {
    const fa = heapF[a]!;
    const fb = heapF[b]!;
    if (fa !== fb) return fa < fb;
    const ha = heapH[a]!;
    const hb = heapH[b]!;
    if (ha !== hb) return ha < hb;
    return heapNode[a]! < heapNode[b]!;
  };

  const heapSwap = (a: number, b: number): void => {
    const tn = heapNode[a]!;
    const tf = heapF[a]!;
    const th = heapH[a]!;
    heapNode[a] = heapNode[b]!;
    heapF[a] = heapF[b]!;
    heapH[a] = heapH[b]!;
    heapNode[b] = tn;
    heapF[b] = tf;
    heapH[b] = th;
  };

  const heapPush = (node: number, f: number, h: number): void => {
    let idx = heapSize;
    heapSize += 1;
    heapNode[idx] = node;
    heapF[idx] = f;
    heapH[idx] = h;
    while (idx > 0) {
      const p = (idx - 1) >> 1;
      if (heapLess(idx, p)) {
        heapSwap(idx, p);
        idx = p;
      } else {
        break;
      }
    }
  };

  const heapPop = (): number => {
    const top = heapNode[0]!;
    heapSize -= 1;
    if (heapSize > 0) {
      heapNode[0] = heapNode[heapSize]!;
      heapF[0] = heapF[heapSize]!;
      heapH[0] = heapH[heapSize]!;
      let idx = 0;
      for (;;) {
        const left = (idx << 1) + 1;
        if (left >= heapSize) break;
        const right = left + 1;
        let smallest = left;
        if (right < heapSize && heapLess(right, left)) {
          smallest = right;
        }
        if (heapLess(smallest, idx)) {
          heapSwap(idx, smallest);
          idx = smallest;
        } else {
          break;
        }
      }
    }
    return top;
  };

  const findPath = (
    startPx: PointPx,
    goalPx: PointPx,
    options?: Omit<PathOptions, "grid">,
  ): PathResult | null => {
    let effectiveMask =
      options?.blockedBasesMask !== undefined
        ? options.blockedBasesMask
        : encodeBlockedBases(options?.blockedBases);

    if (effectiveMask !== 0 && options?.allowExitFromStartBase !== false) {
      for (const base of arena.bases) {
        if ((effectiveMask & (1 << base.index)) !== 0 && isInsideBase(startPx, base)) {
          effectiveMask &= ~(1 << base.index);
        }
      }
    }

    const rawStart = pxToTile(grid, startPx);
    const rawGoal = pxToTile(grid, goalPx);

    // Snap out of static walls / out-of-bounds, without snapping across locked doors.
    const startTile = snapToNearestFreeTile(grid, rawStart.x, rawStart.y, 0);
    const goalTile = snapToNearestFreeTile(grid, rawGoal.x, rawGoal.y, 0);
    if (!startTile || !goalTile) {
      return null;
    }

    // If goal lies inside a blocked (locked/inactive) base or on its blocked door, unreachable.
    if (isTileBlocked(grid, goalTile.x, goalTile.y, effectiveMask)) {
      return null;
    }

    const startIdx = tileIndex(grid, startTile.x, startTile.y);
    const goalIdx = tileIndex(grid, goalTile.x, goalTile.y);

    if (startIdx === goalIdx) {
      const center = tileToCenterPx(grid, startTile.x, startTile.y);
      return {
        tiles: [startTile],
        waypoints: [center],
        distancePx: 0,
      };
    }

    stamp += 1;
    if (stamp >= 0x7fffffff) {
      seenStamp.fill(0);
      closedStamp.fill(0);
      stamp = 1;
    }

    heapSize = 0;
    seenStamp[startIdx] = stamp;
    gScore[startIdx] = 0;
    parent[startIdx] = -1;
    const h0 = octileHeuristic(startTile.x, startTile.y, goalTile.x, goalTile.y);
    heapPush(startIdx, h0, h0);

    let found = false;

    while (heapSize > 0) {
      const curr = heapPop();
      if (closedStamp[curr] === stamp) {
        continue;
      }
      closedStamp[curr] = stamp;

      if (curr === goalIdx) {
        found = true;
        break;
      }

      const cx = curr % widthTiles;
      const cy = (curr - cx) / widthTiles;
      const currG = gScore[curr]!;

      for (let d = 0; d < 8; d += 1) {
        const dx = DIR_DX[d]!;
        const dy = DIR_DY[d]!;
        const nx = cx + dx;
        const ny = cy + dy;

        if (nx < 0 || ny < 0 || nx >= widthTiles || ny >= heightTiles) {
          continue;
        }
        if (isTileBlocked(grid, nx, ny, effectiveMask)) {
          continue;
        }

        // Diagonal move allowed only when both adjacent orthogonal tiles are free (no corner clipping).
        if (d >= 4) {
          if (
            isTileBlocked(grid, cx + dx, cy, effectiveMask) ||
            isTileBlocked(grid, cx, cy + dy, effectiveMask)
          ) {
            continue;
          }
        }

        const nIdx = ny * widthTiles + nx;
        if (closedStamp[nIdx] === stamp) {
          continue;
        }

        const tentativeG = currG + DIR_COST[d]!;
        if (seenStamp[nIdx] !== stamp || tentativeG < gScore[nIdx]!) {
          seenStamp[nIdx] = stamp;
          gScore[nIdx] = tentativeG;
          parent[nIdx] = curr;
          const h = octileHeuristic(nx, ny, goalTile.x, goalTile.y);
          heapPush(nIdx, tentativeG + h, h);
        }
      }
    }

    if (!found) {
      return null;
    }

    const reversed: ArenaTile[] = [];
    let cur = goalIdx;
    while (cur !== -1) {
      const tx = cur % widthTiles;
      const ty = (cur - tx) / widthTiles;
      reversed.push({ x: tx, y: ty });
      cur = parent[cur]!;
    }
    reversed.reverse();

    const startTileBlocked = isTileBlocked(grid, startTile.x, startTile.y, effectiveMask);
    const shouldSmooth = options?.smooth !== false;
    const waypoints = shouldSmooth
      ? smoothTilePath(grid, reversed, effectiveMask, startTileBlocked)
      : reversed.map((t) => tileToCenterPx(grid, t.x, t.y));

    return {
      tiles: reversed,
      waypoints,
      distancePx: polylineLengthPx(waypoints),
    };
  };

  return { findPath };
}

const plannerCache = new WeakMap<ArenaGrid, AStarPlanner>();

export function findPath(
  startPx: PointPx,
  goalPx: PointPx,
  options?: PathOptions,
): PathResult | null {
  const grid = options?.grid ?? getArenaGrid(ARENA_CONTRACT);
  let planner = plannerCache.get(grid);
  if (!planner) {
    planner = createAStarPlanner(grid);
    plannerCache.set(grid, planner);
  }
  return planner.findPath(startPx, goalPx, options);
}
