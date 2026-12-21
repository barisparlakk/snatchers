import { WORLD_HEIGHT_PX, WORLD_WIDTH_PX } from "shared";
import { describe, expect, it } from "vitest";
import { ARENA_CONTRACT, isWallTile } from "../render/arenaData";
import { BASE_PALETTE, DEPOT_COLORS, contrastRatio } from "../render/palette";
import {
  buildMinimapAriaLabel,
  computeMinimapBeltMarks,
  computeMinimapLayout,
  extractWallRects,
  projectRectToMinimap,
  projectToMinimap,
  wallRectsToSvgPath,
} from "./minimapMath";

describe("minimap layout and projection math", () => {
  it("projects all four arena corners accurately inside the padded SVG bounds", () => {
    const layout = computeMinimapLayout(1280, 800, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);

    const topLeft = projectToMinimap({ x: 0, y: 0 }, layout);
    const topRight = projectToMinimap({ x: WORLD_WIDTH_PX, y: 0 }, layout);
    const bottomLeft = projectToMinimap({ x: 0, y: WORLD_HEIGHT_PX }, layout);
    const bottomRight = projectToMinimap({ x: WORLD_WIDTH_PX, y: WORLD_HEIGHT_PX }, layout);

    expect(topLeft.x).toBeCloseTo(layout.padding, 6);
    expect(topLeft.y).toBeCloseTo(layout.padding, 6);

    expect(topRight.x).toBeCloseTo(layout.width - layout.padding, 6);
    expect(topRight.y).toBeCloseTo(layout.padding, 6);

    expect(bottomLeft.x).toBeCloseTo(layout.padding, 6);
    expect(bottomLeft.y).toBeCloseTo(layout.height - layout.padding, 6);

    expect(bottomRight.x).toBeCloseTo(layout.width - layout.padding, 6);
    expect(bottomRight.y).toBeCloseTo(layout.height - layout.padding, 6);
  });

  it("preserves the arena aspect ratio across desktop, tablet, and mobile viewports", () => {
    const worldAspect = WORLD_WIDTH_PX / WORLD_HEIGHT_PX;

    for (const [vw, vh] of [
      [1280, 800],
      [768, 1024],
      [375, 667],
      [1280, 360],
    ] as const) {
      const layout = computeMinimapLayout(vw, vh, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
      const mapAspect = layout.width / layout.height;
      expect(mapAspect).toBeCloseTo(worldAspect, 1);

      const innerW = layout.width - layout.padding * 2;
      const innerH = layout.height - layout.padding * 2;
      expect(layout.scaleX * WORLD_WIDTH_PX).toBeCloseTo(innerW, 5);
      expect(layout.scaleY * WORLD_HEIGHT_PX).toBeCloseTo(innerH, 5);
    }
  });

  it("fits comfortably within a 375px mobile viewport with outer margin and leaves room for HUD top bar", () => {
    const layout = computeMinimapLayout(375, 667, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
    const rightMargin = 375 - (layout.x + layout.width);

    expect(layout.y).toBeGreaterThanOrEqual(8);
    expect(rightMargin).toBeGreaterThanOrEqual(8);
    expect(layout.width).toBeGreaterThanOrEqual(96);
    expect(layout.width).toBeLessThanOrEqual(126);
    // Cash tag (10..142) + timer (150..236) end at x=236; minimap must start right of that
    expect(layout.x).toBeGreaterThan(240);
  });

  it("projects world rectangles consistently with corner points", () => {
    const layout = computeMinimapLayout(768, 1024, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
    const belt = ARENA_CONTRACT.belt.pxRect;
    const mapped = projectRectToMinimap(belt, layout);
    const tl = projectToMinimap({ x: belt.x, y: belt.y }, layout);
    const br = projectToMinimap({ x: belt.x + belt.w, y: belt.y + belt.h }, layout);

    expect(mapped.x).toBeCloseTo(tl.x, 6);
    expect(mapped.y).toBeCloseTo(tl.y, 6);
    expect(mapped.x + mapped.w).toBeCloseTo(br.x, 6);
    expect(mapped.y + mapped.h).toBeCloseTo(br.y, 6);
  });

  it("orients belt chevrons outward from belt.spawnPx and centers the spawn mark on desktop and mobile", () => {
    for (const [vw, vh] of [
      [1280, 800],
      [375, 667],
    ] as const) {
      const layout = computeMinimapLayout(vw, vh, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
      const marks = computeMinimapBeltMarks(ARENA_CONTRACT.belt, layout);
      const expectedSpawn = projectToMinimap(ARENA_CONTRACT.belt.spawnPx, layout);

      expect(marks.spawnPoint.x).toBeCloseTo(expectedSpawn.x, 6);
      expect(marks.spawnPoint.y).toBeCloseTo(expectedSpawn.y, 6);

      // Spawn hatch box and inner core are centered on the projected spawn point
      expect(marks.spawnBox.x + marks.spawnBox.w / 2).toBeCloseTo(expectedSpawn.x, 6);
      expect(marks.spawnCore.x + marks.spawnCore.w / 2).toBeCloseTo(expectedSpawn.x, 6);

      const leftChevrons = marks.chevrons.filter((c) => c.direction === "left");
      const rightChevrons = marks.chevrons.filter((c) => c.direction === "right");
      expect(leftChevrons.length).toBeGreaterThanOrEqual(2);
      expect(rightChevrons.length).toBe(leftChevrons.length);

      for (const left of leftChevrons) {
        expect(left.cx).toBeLessThan(expectedSpawn.x);
        expect(left.cx).toBeGreaterThan(marks.beltRect.x);
        // Left-pointing chevron has its tip strictly left of its tail
        expect(left.tipX).toBeLessThan(left.tailX);
      }

      for (const right of rightChevrons) {
        expect(right.cx).toBeGreaterThan(expectedSpawn.x);
        expect(right.cx).toBeLessThan(marks.beltRect.x + marks.beltRect.w);
        // Right-pointing chevron has its tip strictly right of its tail
        expect(right.tipX).toBeGreaterThan(right.tailX);
      }

      // Left and right chevrons are symmetric around spawnPoint.x
      for (let i = 0; i < leftChevrons.length; i += 1) {
        const leftOffset = expectedSpawn.x - leftChevrons[i].cx;
        const rightOffset = rightChevrons[i].cx - expectedSpawn.x;
        expect(leftOffset).toBeCloseTo(rightOffset, 6);
      }
    }
  });
});

describe("minimap wall bitmap merging", () => {
  it("merges wall tiles into a compact, exact, non-overlapping rectangle list", () => {
    const rects = extractWallRects(ARENA_CONTRACT);

    // Arena has 328 wall tiles; merging should reduce this to ~34 rectangles
    expect(rects.length).toBeGreaterThan(10);
    expect(rects.length).toBeLessThanOrEqual(48);

    // Verify exact tile-for-tile coverage with zero overlaps and zero false positives
    const covered = new Set<string>();
    const tileSize = ARENA_CONTRACT.tileSize;
    for (const rect of rects) {
      expect(rect.x % tileSize).toBe(0);
      expect(rect.y % tileSize).toBe(0);
      expect(rect.w % tileSize).toBe(0);
      expect(rect.h % tileSize).toBe(0);

      const startTx = rect.x / tileSize;
      const startTy = rect.y / tileSize;
      const tw = rect.w / tileSize;
      const th = rect.h / tileSize;

      for (let ty = startTy; ty < startTy + th; ty += 1) {
        for (let tx = startTx; tx < startTx + tw; tx += 1) {
          const key = `${tx},${ty}`;
          expect(covered.has(key)).toBe(false);
          expect(isWallTile(tx, ty, ARENA_CONTRACT)).toBe(true);
          covered.add(key);
        }
      }
    }

    let expectedWallTiles = 0;
    for (let ty = 0; ty < ARENA_CONTRACT.heightTiles; ty += 1) {
      for (let tx = 0; tx < ARENA_CONTRACT.widthTiles; tx += 1) {
        if (isWallTile(tx, ty, ARENA_CONTRACT)) {
          expectedWallTiles += 1;
          expect(covered.has(`${tx},${ty}`)).toBe(true);
        }
      }
    }
    expect(covered.size).toBe(expectedWallTiles);
  });

  it("serializes merged wall rectangles into a compact SVG path", () => {
    const layout = computeMinimapLayout(1280, 800, WORLD_WIDTH_PX, WORLD_HEIGHT_PX);
    const rects = extractWallRects(ARENA_CONTRACT);
    const path = wallRectsToSvgPath(rects, layout);

    expect(path.startsWith("M")).toBe(true);
    expect(path.endsWith("Z")).toBe(true);
    const subpaths = path.match(/Z/g) ?? [];
    expect(subpaths).toHaveLength(rects.length);
  });
});

describe("minimap accessibility and contrast", () => {
  it("formats concise screen-reader labels", () => {
    expect(buildMinimapAriaLabel(6, 0)).toBe("Arena map, 6 players, your base 1");
    expect(buildMinimapAriaLabel(1, 2)).toBe("Arena map, 1 player, your base 3");
    expect(buildMinimapAriaLabel(0, null)).toBe("Arena map, 0 players");
  });

  it("keeps meaningful minimap strokes and fills above WCAG AA non-text contrast (3:1)", () => {
    const AA_UI = 3.0;
    expect(contrastRatio(DEPOT_COLORS.chalkMutedHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(AA_UI);
    expect(contrastRatio(DEPOT_COLORS.sodiumHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(AA_UI);
    expect(contrastRatio(DEPOT_COLORS.sodiumHex, DEPOT_COLORS.inkHex)).toBeGreaterThanOrEqual(AA_UI);
    expect(contrastRatio(DEPOT_COLORS.chalkHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(AA_UI);

    for (const crew of BASE_PALETTE) {
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.asphaltHex)).toBeGreaterThanOrEqual(AA_UI);
      expect(contrastRatio(crew.rimHex, DEPOT_COLORS.inkHex)).toBeGreaterThanOrEqual(AA_UI);
    }
  });
});
