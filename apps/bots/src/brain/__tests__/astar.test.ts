import { performance } from "node:perf_hooks";
import { ARENA_CONTRACT, isWallTile, type PointPx } from "shared";
import { describe, expect, it } from "vitest";
import {
  createAStarPlanner,
  createRng,
  encodeBlockedBases,
  findPath,
  getArenaGrid,
  hasLineOfSight,
  isTileBlocked,
  tileToCenterPx,
} from "../index.js";

describe("A* pathfinding on arena grid", () => {
  const grid = getArenaGrid(ARENA_CONTRACT);

  it("finds valid paths between bases and to the conveyor belt without corner clipping", () => {
    const pairs: readonly [PointPx, PointPx][] = [
      [ARENA_CONTRACT.bases[0]!.spawn, ARENA_CONTRACT.bases[5]!.spawn],
      [ARENA_CONTRACT.bases[1]!.spawn, ARENA_CONTRACT.bases[4]!.spawn],
      [ARENA_CONTRACT.bases[2]!.spawn, ARENA_CONTRACT.belt.startPx],
      [ARENA_CONTRACT.bases[3]!.pedestals[0]!.px, ARENA_CONTRACT.bases[0]!.pedestals[5]!.px],
      [ARENA_CONTRACT.bases[4]!.kiosk, ARENA_CONTRACT.belt.endPx],
    ];

    for (const [start, goal] of pairs) {
      const result = findPath(start, goal);
      expect(result).not.toBeNull();
      const path = result!;
      expect(path.tiles.length).toBeGreaterThan(1);
      expect(path.waypoints.length).toBeGreaterThanOrEqual(2);
      expect(path.distancePx).toBeGreaterThan(0);

      // Every tile on the raw path must be walkable and never clip a corner diagonally
      for (let i = 0; i < path.tiles.length; i += 1) {
        const cur = path.tiles[i]!;
        expect(isWallTile(cur.x, cur.y, ARENA_CONTRACT)).toBe(false);
        if (i > 0) {
          const prev = path.tiles[i - 1]!;
          const dx = cur.x - prev.x;
          const dy = cur.y - prev.y;
          expect(Math.abs(dx)).toBeLessThanOrEqual(1);
          expect(Math.abs(dy)).toBeLessThanOrEqual(1);
          if (dx !== 0 && dy !== 0) {
            // Both adjacent orthogonal tiles must be free (no corner clipping)
            expect(isWallTile(prev.x + dx, prev.y, ARENA_CONTRACT)).toBe(false);
            expect(isWallTile(prev.x, prev.y + dy, ARENA_CONTRACT)).toBe(false);
          }
        }
      }

      // Every smoothed waypoint must be a tile center with clear LOS between consecutive waypoints
      for (let i = 0; i < path.waypoints.length; i += 1) {
        const wp = path.waypoints[i]!;
        expect(wp.x % ARENA_CONTRACT.tileSize).toBe(ARENA_CONTRACT.tileSize / 2);
        expect(wp.y % ARENA_CONTRACT.tileSize).toBe(ARENA_CONTRACT.tileSize / 2);
        if (i > 0) {
          expect(hasLineOfSight(grid, path.waypoints[i - 1]!, wp, 0)).toBe(true);
        }
      }
    }
  });

  it("blocks entry into locked rival bases while allowing intruders inside to exit", () => {
    const plazaPt: PointPx = { x: 960, y: 640 };
    const base0Inside = ARENA_CONTRACT.bases[0]!.pedestals[0]!.px;
    const base0DoorTile = ARENA_CONTRACT.bases[0]!.door.tiles[0]!;
    const base0DoorCenter = tileToCenterPx(grid, base0DoorTile.x, base0DoorTile.y);

    // Unlocked: path exists
    expect(findPath(plazaPt, base0Inside)).not.toBeNull();

    // Locked base 0: entering from plaza returns null
    expect(findPath(plazaPt, base0Inside, { blockedBases: [0] })).toBeNull();
    expect(findPath(plazaPt, base0DoorCenter, { blockedBases: [0] })).toBeNull();

    // Locked base 0: intruder already inside can still exit to plaza
    const exitPath = findPath(base0Inside, plazaPt, { blockedBases: [0] });
    expect(exitPath).not.toBeNull();
    expect(exitPath!.tiles.length).toBeGreaterThan(2);

    // Path between two other points avoids locked base doors completely
    const mask = encodeBlockedBases([0, 1, 2, 3, 4, 5]);
    const acrossPlaza = findPath(
      { x: ARENA_CONTRACT.bases[0]!.spawn.x, y: 304 },
      { x: ARENA_CONTRACT.bases[2]!.spawn.x, y: 304 },
      { blockedBasesMask: mask },
    );
    expect(acrossPlaza).not.toBeNull();
    for (const t of acrossPlaza!.tiles) {
      expect(isTileBlocked(grid, t.x, t.y, mask)).toBe(false);
    }
  });

  it("snaps start and goal inside walls to the nearest free tile", () => {
    // Top-left perimeter wall (0, 0) and the corner of base 0 (5, 3)
    const wallStart: PointPx = { x: 8, y: 8 };
    const baseWallGoal: PointPx = { x: 5 * 32 + 10, y: 3 * 32 + 10 };

    expect(isWallTile(0, 0, ARENA_CONTRACT)).toBe(true);
    expect(isWallTile(5, 3, ARENA_CONTRACT)).toBe(true);

    const path = findPath(wallStart, baseWallGoal);
    expect(path).not.toBeNull();
    for (const t of path!.tiles) {
      expect(isWallTile(t.x, t.y, ARENA_CONTRACT)).toBe(false);
    }
  });

  it("is strictly deterministic across repeated runs", () => {
    const start = ARENA_CONTRACT.bases[0]!.pedestals[2]!.px;
    const goal = ARENA_CONTRACT.bases[5]!.pedestals[3]!.px;

    const first = findPath(start, goal, { blockedBases: [1, 4] });
    const second = findPath(start, goal, { blockedBases: [1, 4] });
    expect(first).toEqual(second);
  });

  it("computes 200 random full-arena paths with median < 5 ms (target avg < 2 ms)", () => {
    const walkable: PointPx[] = [];
    for (let ty = 0; ty < grid.heightTiles; ty += 1) {
      for (let tx = 0; tx < grid.widthTiles; tx += 1) {
        if (!isWallTile(tx, ty, ARENA_CONTRACT)) {
          walkable.push(tileToCenterPx(grid, tx, ty));
        }
      }
    }

    const rng = createRng(424242);
    const planner = createAStarPlanner(grid);
    const pairs: [PointPx, PointPx][] = [];
    for (let i = 0; i < 200; i += 1) {
      const a = walkable[Math.floor(rng() * walkable.length)]!;
      const b = walkable[Math.floor(rng() * walkable.length)]!;
      pairs.push([a, b]);
    }

    // Warm up JIT
    for (let i = 0; i < 10; i += 1) {
      planner.findPath(pairs[i]![0], pairs[i]![1]);
    }

    const timesMs: number[] = [];
    for (const [a, b] of pairs) {
      const t0 = performance.now();
      const res = planner.findPath(a, b);
      const dt = performance.now() - t0;
      expect(res).not.toBeNull();
      timesMs.push(dt);
    }

    const sorted = [...timesMs].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const avg = timesMs.reduce((s, v) => s + v, 0) / timesMs.length;

    expect(median).toBeLessThan(5);
    expect(avg).toBeLessThan(2);
  });
});
