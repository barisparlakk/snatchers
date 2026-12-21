import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BASE_SLOT_COUNT,
  CONVEYOR_RIDE_DURATION_MS,
  GRID_HEIGHT_TILES,
  GRID_WIDTH_TILES,
  PEDESTALS_PER_BASE,
  TILE_SIZE_PX,
  WORLD_HEIGHT_PX,
  WORLD_WIDTH_PX,
} from "shared";
import { describe, expect, it } from "vitest";
import {
  ARENA_CONTRACT,
  assertArenaMatchesSharedConfig,
  clampToWorld,
  isWallPx,
  isWallTile,
} from "./arenaData";
import { computeBeltChevronPositions, getBeltSpeedPxPerSec } from "./beltRenderer";
import { clampWorldRect, computeResponsiveZoom } from "./cameraController";
import {
  computeMinimapLayout,
  worldRectToMinimapRect,
  worldToMinimapPoint,
} from "./minimapRenderer";
import { MockPlayerSimulation, isMockModeEnabled } from "./mockSimulation";
import {
  ARENA_COLORS,
  BASE_PALETTE,
  DEPOT_COLORS,
  contrastRatio,
  getBaseColorTheme,
} from "./palette";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");

describe("arenaData contract", () => {
  it("matches shared game-config constants", () => {
    expect(() => assertArenaMatchesSharedConfig(ARENA_CONTRACT)).not.toThrow();
    expect(ARENA_CONTRACT.widthPx).toBe(WORLD_WIDTH_PX);
    expect(ARENA_CONTRACT.heightPx).toBe(WORLD_HEIGHT_PX);
    expect(ARENA_CONTRACT.tileSize).toBe(TILE_SIZE_PX);
    expect(ARENA_CONTRACT.widthTiles).toBe(GRID_WIDTH_TILES);
    expect(ARENA_CONTRACT.heightTiles).toBe(GRID_HEIGHT_TILES);
    expect(ARENA_CONTRACT.bases).toHaveLength(BASE_SLOT_COUNT);
    for (const base of ARENA_CONTRACT.bases) {
      expect(base.pedestals).toHaveLength(PEDESTALS_PER_BASE);
    }
  });

  it("identifies perimeter walls as solid and spawns, doors, and pedestals as walkable", () => {
    expect(isWallTile(0, 0)).toBe(true);
    expect(isWallTile(GRID_WIDTH_TILES - 1, GRID_HEIGHT_TILES - 1)).toBe(true);
    expect(isWallTile(-1, 5)).toBe(true);
    expect(isWallTile(GRID_WIDTH_TILES, 5)).toBe(true);

    for (const base of ARENA_CONTRACT.bases) {
      expect(isWallPx(base.spawn.x, base.spawn.y)).toBe(false);
      expect(isWallPx(base.kiosk.x, base.kiosk.y)).toBe(false);
      for (const doorTile of base.door.tiles) {
        expect(isWallTile(doorTile.x, doorTile.y)).toBe(false);
      }
      for (const pedestal of base.pedestals) {
        expect(isWallPx(pedestal.px.x, pedestal.px.y)).toBe(false);
      }
    }
  });

  it("clamps coordinates into world bounds", () => {
    expect(clampToWorld(-50, 9999, 16)).toEqual({
      x: 16,
      y: WORLD_HEIGHT_PX - 16,
    });
  });
});

describe("palette and WCAG accessibility", () => {
  it("defines 6 unique base accent colors and wraps safely", () => {
    expect(BASE_PALETTE).toHaveLength(BASE_SLOT_COUNT);
    const hexes = new Set(BASE_PALETTE.map((c) => c.fillHex));
    expect(hexes.size).toBe(BASE_SLOT_COUNT);
    expect(getBaseColorTheme(0).baseIndex).toBe(0);
    expect(getBaseColorTheme(-1).baseIndex).toBe(5);
    expect(getBaseColorTheme(7).baseIndex).toBe(1);
  });

  it("keeps player name tag text contrast well above WCAG AA (4.5:1)", () => {
    const ratio = contrastRatio(ARENA_COLORS.nameTagTextHex, ARENA_COLORS.nameTagBgHex);
    expect(ratio).toBeGreaterThanOrEqual(7);
  });
});

describe("beltRenderer math", () => {
  it("derives belt speed from arena lengthPx and shared ride duration", () => {
    const expected = ARENA_CONTRACT.belt.lengthPx / (CONVEYOR_RIDE_DURATION_MS / 1000);
    expect(getBeltSpeedPxPerSec(ARENA_CONTRACT.belt)).toBeCloseTo(expected, 5);
  });

  it("advances chevrons left to right inside belt.pxRect", () => {
    const t0 = computeBeltChevronPositions(ARENA_CONTRACT.belt, 0, 48);
    const t1 = computeBeltChevronPositions(ARENA_CONTRACT.belt, 0.2, 48);
    expect(t0.length).toBeGreaterThan(10);
    expect(t1[0]).toBeGreaterThan(t0[0]);

    const minX = ARENA_CONTRACT.belt.pxRect.x;
    const maxX = ARENA_CONTRACT.belt.pxRect.x + ARENA_CONTRACT.belt.pxRect.w;
    for (const x of [...t0, ...t1]) {
      expect(x).toBeGreaterThan(minX);
      expect(x).toBeLessThan(maxX);
    }
  });
});

describe("cameraController and minimapRenderer math", () => {
  it("keeps zoom 1 on desktop and zooms out gently on 375px mobile", () => {
    expect(computeResponsiveZoom(1280)).toBe(1);
    expect(computeResponsiveZoom(768)).toBe(1);
    const mobileZoom = computeResponsiveZoom(375);
    expect(mobileZoom).toBeGreaterThanOrEqual(0.68);
    expect(mobileZoom).toBeLessThan(1);
  });

  it("clamps camera viewport rectangles inside world dimensions", () => {
    expect(clampWorldRect({ x: -100, y: 200, w: 3000, h: 1500 }, 1920, 1280)).toEqual({
      x: 0,
      y: 200,
      w: 1920,
      h: 1080,
    });
  });

  it("fits minimap cleanly within both 1280px desktop and 375px mobile viewports", () => {
    for (const [vw, vh] of [
      [1280, 720],
      [768, 1024],
      [375, 667],
    ] as const) {
      const layout = computeMinimapLayout(vw, vh, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
      expect(layout.x).toBeGreaterThanOrEqual(0);
      expect(layout.y).toBeGreaterThanOrEqual(0);
      expect(layout.x + layout.width).toBeLessThanOrEqual(vw);
      expect(layout.y + layout.height).toBeLessThanOrEqual(vh);

      const topLeft = worldToMinimapPoint(layout, 0, 0);
      const bottomRight = worldToMinimapPoint(layout, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
      expect(bottomRight.x - topLeft.x).toBeCloseTo(layout.width - layout.padding * 2, 4);
      expect(bottomRight.y - topLeft.y).toBeCloseTo(layout.height - layout.padding * 2, 4);

      const mapped = worldRectToMinimapRect(layout, ARENA_CONTRACT.plaza.pxRect);
      expect(mapped.w).toBeGreaterThan(0);
      expect(mapped.h).toBeGreaterThan(0);
    }
  });
});

describe("mockSimulation gating and wall safety", () => {
  it("enables mock mode only when ?mock=1 is explicitly set", () => {
    expect(isMockModeEnabled("")).toBe(false);
    expect(isMockModeEnabled("?room=abc")).toBe(false);
    expect(isMockModeEnabled("?mock=0")).toBe(false);
    expect(isMockModeEnabled("?mock=true")).toBe(false);
    expect(isMockModeEnabled("?mock=1")).toBe(true);
    expect(isMockModeEnabled("?debug=1&mock=1")).toBe(true);
  });

  it("moves 6 mock players around the arena without ever entering wall tiles", () => {
    const sim = new MockPlayerSimulation(ARENA_CONTRACT);
    const initial = sim.getSnapshot();
    expect(initial).toHaveLength(6);
    expect(initial.map((p) => p.baseIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(initial.filter((p) => p.isLocal)).toHaveLength(1);

    // Simulate 10 seconds at 60Hz
    let latest = initial;
    for (let i = 0; i < 600; i += 1) {
      latest = sim.step(1000 / 60);
      for (const p of latest) {
        expect(isWallPx(p.x, p.y)).toBe(false);
      }
    }

    // Verify all 6 players moved meaningfully from their starting positions
    const movedCount = latest.filter((p, idx) => {
      const start = initial[idx];
      return Math.hypot(p.x - start.x, p.y - start.y) > 20;
    }).length;
    expect(movedCount).toBe(6);

    const nextLocalId = sim.cycleLocalPlayer();
    expect(nextLocalId).toBe("mock-player-1");
    expect(sim.getSnapshot()[1].isLocal).toBe(true);
  });
});

describe("public map assets sync", () => {
  it("keeps apps/web/public/game assets byte-identical to assets/maps", () => {
    for (const filename of ["arena.tmj", "kenney_topdown_32.png"]) {
      const srcHash = createHash("sha256")
        .update(readFileSync(path.join(repoRoot, "assets/maps", filename)))
        .digest("hex");
      const dstHash = createHash("sha256")
        .update(readFileSync(path.join(repoRoot, "apps/web/public/game", filename)))
        .digest("hex");
      expect(dstHash).toBe(srcHash);
    }
  });
});

describe("depot design tokens", () => {
  const AA_TEXT = 4.5;
  const pairs: Array<[string, string, string]> = [
    ["chalk on ink", DEPOT_COLORS.chalkHex, DEPOT_COLORS.inkHex],
    ["chalk on panel", DEPOT_COLORS.chalkHex, DEPOT_COLORS.panelHex],
    ["chalk on asphalt", DEPOT_COLORS.chalkHex, DEPOT_COLORS.asphaltHex],
    ["muted on ink", DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.inkHex],
    ["muted on panel", DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.panelHex],
    ["ink on sodium", DEPOT_COLORS.inkHex, DEPOT_COLORS.sodiumHex],
    ["tag ink on tag paper", DEPOT_COLORS.tagInkHex, DEPOT_COLORS.tagPaperHex],
    ["stamp on tag paper", DEPOT_COLORS.tagStampHex, DEPOT_COLORS.tagPaperHex],
    ["alarm on ink", DEPOT_COLORS.alarmHex, DEPOT_COLORS.inkHex],
  ];

  it.each(pairs)("%s meets WCAG AA for text", (_name, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("crew rim colours stay visible (3:1) on the asphalt floor", () => {
    for (const crew of BASE_PALETTE) {
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(3);
    }
  });
});
