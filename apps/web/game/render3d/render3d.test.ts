import { describe, expect, it } from "vitest";
import {
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_RIDE_DURATION_MS,
  CONVEYOR_SPAWN_INTERVAL_MS,
  RARITY_BY_ID,
  SPECIES_BY_ID,
  TILE_SIZE_PX,
} from "shared";
import { ARENA_CONTRACT, isWallTile } from "../render/arenaData";
import { TAG_SPEC } from "../render/palette";
import {
  computeBeltPositionAtTime,
  computeBeltScheduleAtTime,
  computeCameraDistance,
  countSetWallBits,
  deterministicTagTiltDeg,
  extractWallInstances,
  generateBarcodeFromId,
  sceneToWorldPx,
  worldPxToScene,
  worldRectToScene,
} from "./math";
import {
  NARROW_VIEWPORT_MAX_BELT_TAGS,
  PEDESTAL_TAG_PROXIMITY_TILES,
  computeVisibleTagIds,
  formatTagPrice,
  resolveRarityStamp,
  type TagVisibilityCandidate,
} from "./tags";
import {
  CAMERA_FOV_DEG,
  CAMERA_TILT_DEG,
  DESKTOP_VISIBLE_WORLD_PX,
  MOBILE_VISIBLE_WORLD_PX,
  computeCameraFraming,
  computeVisibleWorldWidthPx,
} from "./world/camera";

describe("render3d pure helpers", () => {
  describe("wall bitmap -> instance list", () => {
    it("extracts exactly one instance per set bit in ARENA_CONTRACT.wallBitmap", () => {
      const instances = extractWallInstances(ARENA_CONTRACT);
      const setBits = countSetWallBits(ARENA_CONTRACT);

      expect(setBits).toBeGreaterThan(0);
      expect(instances).toHaveLength(setBits);

      const coordSet = new Set<string>();
      for (const tile of instances) {
        expect(isWallTile(tile.tx, tile.ty, ARENA_CONTRACT)).toBe(true);
        expect(tile.x).toBe(tile.tx + 0.5);
        expect(tile.z).toBe(tile.ty + 0.5);
        coordSet.add(`${tile.tx},${tile.ty}`);
      }
      // Every extracted coordinate is unique
      expect(coordSet.size).toBe(setBits);

      // Perimeter corner (0, 0) is a wall, plaza center (30, 20) and base doorways are open
      expect(coordSet.has("0,0")).toBe(true);
      expect(coordSet.has("30,20")).toBe(false);
      for (const base of ARENA_CONTRACT.bases) {
        for (const doorTile of base.door.tiles) {
          expect(coordSet.has(`${doorTile.x},${doorTile.y}`)).toBe(false);
        }
      }
    });
  });

  describe("world px -> scene coordinate mapping", () => {
    it("maps 1 world px to 1/32 scene units, world y to scene z, and preserves height y", () => {
      expect(worldPxToScene({ x: 0, y: 0 })).toEqual({ x: 0, y: 0, z: 0 });
      expect(worldPxToScene({ x: 32, y: 64 }, 1.2)).toEqual({ x: 1, y: 1.2, z: 2 });
      expect(worldPxToScene(ARENA_CONTRACT.belt.startPx, 0.29)).toEqual({
        x: 400 / TILE_SIZE_PX,
        y: 0.29,
        z: 640 / TILE_SIZE_PX,
      });
      expect(worldPxToScene(ARENA_CONTRACT.belt.endPx, 0)).toEqual({
        x: 1520 / TILE_SIZE_PX,
        y: 0,
        z: 640 / TILE_SIZE_PX,
      });
    });

    it("round-trips scene coordinates back to world px and maps rects with centers", () => {
      const sample = { x: 800, y: 472 };
      const scene = worldPxToScene(sample);
      expect(sceneToWorldPx(scene.x, scene.z)).toEqual(sample);

      const beltRect = worldRectToScene(ARENA_CONTRACT.belt.pxRect);
      expect(beltRect).toEqual({
        x: 12,
        z: 19,
        w: 36,
        d: 2,
        cx: 30,
        cz: 20,
      });
    });
  });

  describe("belt position and schedule at time t", () => {
    const belt = ARENA_CONTRACT.belt;

    it("interpolates linearly from startPx to endPx over CONVEYOR_RIDE_DURATION_MS", () => {
      const atStart = computeBeltPositionAtTime(belt, 1000, 1000);
      expect(atStart.active).toBe(true);
      expect(atStart.progress).toBe(0);
      expect(atStart.x).toBe(belt.startPx.x);
      expect(atStart.y).toBe(belt.startPx.y);

      const atMid = computeBeltPositionAtTime(
        belt,
        1000,
        1000 + CONVEYOR_RIDE_DURATION_MS / 2,
      );
      expect(atMid.active).toBe(true);
      expect(atMid.progress).toBeCloseTo(0.5);
      expect(atMid.x).toBeCloseTo((belt.startPx.x + belt.endPx.x) / 2);
      expect(atMid.y).toBeCloseTo((belt.startPx.y + belt.endPx.y) / 2);

      const atEnd = computeBeltPositionAtTime(
        belt,
        1000,
        1000 + CONVEYOR_RIDE_DURATION_MS,
      );
      expect(atEnd.active).toBe(false);
      expect(atEnd.progress).toBe(1);
      expect(atEnd.x).toBe(belt.endPx.x);

      const beforeSpawn = computeBeltPositionAtTime(belt, 5000, 2000);
      expect(beforeSpawn.active).toBe(false);
      expect(beforeSpawn.x).toBe(belt.startPx.x);
    });

    it("spawns every CONVEYOR_SPAWN_INTERVAL_MS, caps at CONVEYOR_MAX_VISIBLE_ITEMS, and prices from shared", () => {
      for (const nowMs of [0, 1500, 3000, 7420, 15000, 42123]) {
        const items = computeBeltScheduleAtTime(belt, nowMs);
        expect(items.length).toBeGreaterThan(0);
        expect(items.length).toBeLessThanOrEqual(CONVEYOR_MAX_VISIBLE_ITEMS);

        // Verify exact pricing formula from shared constants
        for (const item of items) {
          const expectedPrice =
            SPECIES_BY_ID[item.speciesId].basePrice *
            RARITY_BY_ID[item.rarityId].priceMultiplier;
          expect(item.price).toBe(expectedPrice);
          expect(item.position.x).toBeGreaterThanOrEqual(belt.startPx.x);
          expect(item.position.x).toBeLessThanOrEqual(belt.endPx.x);
        }

        // Adjacent spawns are separated by CONVEYOR_SPAWN_INTERVAL_MS
        for (let i = 1; i < items.length; i += 1) {
          expect(items[i].spawnTimeMs - items[i - 1].spawnTimeMs).toBe(
            CONVEYOR_SPAWN_INTERVAL_MS,
          );
        }

        // At least one legendary creature rides the belt at every point in the cycle
        expect(items.some((item) => item.rarityId === 3)).toBe(true);
      }
    });
  });

  describe("shipping tag barcode determinism", () => {
    it("produces identical barcodes and tilt for the same id and distinct ones for different ids", () => {
      const a1 = generateBarcodeFromId("belt-12-11-3");
      const a2 = generateBarcodeFromId("belt-12-11-3");
      const b = generateBarcodeFromId("belt-13-0-0");

      expect(a1).toEqual(a2);
      expect(a1.hash).not.toBe(b.hash);
      expect(a1.bits).not.toEqual(b.bits);

      // Guard bars at both ends, non-empty interior bars
      expect(a1.bits[0]).toBe(1);
      expect(a1.bits[a1.bits.length - 1]).toBe(1);
      expect(a1.bars.length).toBeGreaterThanOrEqual(3);
      for (const bar of a1.bars) {
        expect(bar.x).toBeGreaterThanOrEqual(0);
        expect(bar.x + bar.width).toBeLessThanOrEqual(100.01);
        expect(bar.width).toBeGreaterThan(0);
      }

      // Deterministic hang tilt stays within TAG_SPEC.maxTiltDeg
      for (const id of ["belt-0", "belt-1", "ped-0-0", "ped-1-0", "legend-99"]) {
        const tilt = deterministicTagTiltDeg(id);
        expect(tilt).toBe(deterministicTagTiltDeg(id));
        expect(Math.abs(tilt)).toBeLessThanOrEqual(TAG_SPEC.maxTiltDeg);
      }
    });
  });

  describe("responsive camera framing", () => {
    it("zooms out for 375x667 portrait mobile relative to 1280x800 desktop", () => {
      const desktopDist = computeCameraDistance(1280 / 800);
      const mobileDist = computeCameraDistance(375 / 667);

      expect(mobileDist).toBeGreaterThan(desktopDist * 1.35);
    });

    it("frames ~1100 world px wide at 1280x800 and ~520 world px wide at 375x667", () => {
      const desktop = computeCameraFraming(1280, 800);
      const desktopVisiblePx = computeVisibleWorldWidthPx(
        desktop.distance,
        desktop.aspect,
        desktop.fovDeg,
      );
      expect(desktop.fovDeg).toBe(CAMERA_FOV_DEG);
      expect(desktop.fovDeg).toBeGreaterThanOrEqual(35);
      expect(desktop.fovDeg).toBeLessThanOrEqual(40);
      expect((desktop.tiltRad * 180) / Math.PI).toBeCloseTo(CAMERA_TILT_DEG, 5);
      expect(desktop.targetVisibleWorldPx).toBe(DESKTOP_VISIBLE_WORLD_PX);
      expect(desktopVisiblePx).toBeCloseTo(1100, 0);

      const mobile = computeCameraFraming(375, 667);
      const mobileVisiblePx = computeVisibleWorldWidthPx(
        mobile.distance,
        mobile.aspect,
        mobile.fovDeg,
      );
      expect(mobile.targetVisibleWorldPx).toBe(MOBILE_VISIBLE_WORLD_PX);
      expect(mobileVisiblePx).toBeCloseTo(520, 0);
      expect(mobile.distance).toBeGreaterThan(desktop.distance);

      // Intermediate viewport scales monotonically between mobile and desktop targets
      const tablet = computeCameraFraming(768, 1024);
      expect(tablet.targetVisibleWorldPx).toBeGreaterThan(MOBILE_VISIBLE_WORLD_PX);
      expect(tablet.targetVisibleWorldPx).toBeLessThan(DESKTOP_VISIBLE_WORLD_PX);
    });
  });

  describe("shipping tag formatting & visibility rules", () => {
    it("formats prices without currency symbols and stamps only Rare and above", () => {
      expect(formatTagPrice(45)).toBe("45");
      expect(formatTagPrice(4800)).toBe("4,800");
      expect(formatTagPrice(12500)).toBe("12,500");
      expect(formatTagPrice(45)).not.toContain("$");
      expect(formatTagPrice(4800)).not.toContain("$");

      expect(resolveRarityStamp(0)).toBeNull();
      expect(resolveRarityStamp(1)).toBe("RARE");
      expect(resolveRarityStamp(2)).toBe("EPIC");
      expect(resolveRarityStamp(3)).toBe("LEGEND");
    });

    it("shows belt tags by default, gates pedestal tags to ~3 tiles, and caps narrow viewports to 3 nearest belt tags", () => {
      const candidates: TagVisibilityCandidate[] = [
        { id: "belt-far-left", kind: "belt", x: 14, z: 20 },
        { id: "belt-mid-left", kind: "belt", x: 20, z: 20 },
        { id: "belt-center", kind: "belt", x: 23, z: 20 },
        { id: "belt-mid-right", kind: "belt", x: 26, z: 20 },
        { id: "belt-far-right", kind: "belt", x: 35, z: 20 },
        { id: "ped-near", kind: "pedestal", x: 23.5, z: 17.5 }, // dist = 2.0 <= 3
        { id: "ped-edge", kind: "pedestal", x: 25, z: 16 }, // dist = 3.0 <= 3
        { id: "ped-far", kind: "pedestal", x: 12, z: 6 }, // dist > 3
      ];

      const player = { x: 22, z: 16 };

      // Desktop (1280px): all 5 belt tags visible + only pedestals within 3 tiles
      const desktopVisible = computeVisibleTagIds(candidates, player, 1280);
      expect(desktopVisible.has("belt-far-left")).toBe(true);
      expect(desktopVisible.has("belt-mid-left")).toBe(true);
      expect(desktopVisible.has("belt-center")).toBe(true);
      expect(desktopVisible.has("belt-mid-right")).toBe(true);
      expect(desktopVisible.has("belt-far-right")).toBe(true);
      expect(desktopVisible.has("ped-near")).toBe(true);
      expect(desktopVisible.has("ped-edge")).toBe(true);
      expect(desktopVisible.has("ped-far")).toBe(false);

      // Mobile (375px <= 480px): at most 3 nearest belt tags + nearby pedestals
      const mobileVisible = computeVisibleTagIds(candidates, player, 375);
      const visibleBeltIds = candidates
        .filter((c) => c.kind === "belt" && mobileVisible.has(c.id))
        .map((c) => c.id);
      expect(visibleBeltIds).toHaveLength(NARROW_VIEWPORT_MAX_BELT_TAGS);
      expect(mobileVisible.has("belt-center")).toBe(true); // dx=1, dz=4 -> d2=17
      expect(mobileVisible.has("belt-mid-left")).toBe(true); // dx=-2, dz=4 -> d2=20
      expect(mobileVisible.has("belt-mid-right")).toBe(true); // dx=4, dz=4 -> d2=32
      expect(mobileVisible.has("belt-far-left")).toBe(false); // dx=-8, dz=4 -> d2=80
      expect(mobileVisible.has("belt-far-right")).toBe(false); // dx=13, dz=4 -> d2=185

      // Boundary check at exactly 480px vs 481px
      expect(
        candidates.filter((c) => c.kind === "belt" && computeVisibleTagIds(candidates, player, 480).has(c.id)),
      ).toHaveLength(3);
      expect(
        candidates.filter((c) => c.kind === "belt" && computeVisibleTagIds(candidates, player, 481).has(c.id)),
      ).toHaveLength(5);

      // Moving away hides every pedestal beyond PEDESTAL_TAG_PROXIMITY_TILES
      const farVisible = computeVisibleTagIds(
        candidates,
        { x: 40, z: 25 },
        1280,
        PEDESTAL_TAG_PROXIMITY_TILES,
      );
      expect(farVisible.has("ped-near")).toBe(false);
      expect(farVisible.has("ped-edge")).toBe(false);
      expect(farVisible.has("ped-far")).toBe(false);
    });
  });
});
