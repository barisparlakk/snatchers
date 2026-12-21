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
  BELT_DROP_DURATION_MS,
  beltPosition,
  computeBeltCreatureMotion,
  computeBeltPositionAtTime,
  computeBeltScheduleAtTime,
  computeCameraDistance,
  countSetWallBits,
  deterministicTagTiltDeg,
  extractWallInstances,
  generateBarcodeFromId,
  resolveBeltDirection,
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

  describe("centre-out belt position and schedule at time t", () => {
    const belt = ARENA_CONTRACT.belt;
    const halfRideMs = CONVEYOR_RIDE_DURATION_MS / 2;

    it("spawns at belt.spawnPx and rides to both exits in 7,500 ms at constant speed", () => {
      expect(belt.direction).toBe("center-out");
      expect(halfRideMs).toBe(7500);

      // Right ride: spawnPx -> endPx
      const rightStart = beltPosition(belt, "right", 0);
      expect(rightStart.active).toBe(true);
      expect(rightStart.direction).toBe("right");
      expect(rightStart.progress).toBe(0);
      expect(rightStart.x).toBe(belt.spawnPx.x);
      expect(rightStart.y).toBe(belt.spawnPx.y);

      const rightAlmostEnd = beltPosition(belt, "right", halfRideMs - 1);
      expect(rightAlmostEnd.active).toBe(true);
      expect(rightAlmostEnd.x).toBeLessThan(belt.endPx.x);

      const rightEnd = beltPosition(belt, "right", halfRideMs);
      expect(rightEnd.active).toBe(false);
      expect(rightEnd.progress).toBe(1);
      expect(rightEnd.x).toBe(belt.endPx.x);
      expect(rightEnd.y).toBe(belt.endPx.y);

      // Left ride: spawnPx -> startPx
      const leftStart = beltPosition(belt, "left", 0);
      expect(leftStart.active).toBe(true);
      expect(leftStart.direction).toBe("left");
      expect(leftStart.progress).toBe(0);
      expect(leftStart.x).toBe(belt.spawnPx.x);
      expect(leftStart.y).toBe(belt.spawnPx.y);

      const leftAlmostEnd = beltPosition(belt, "left", halfRideMs - 1);
      expect(leftAlmostEnd.active).toBe(true);
      expect(leftAlmostEnd.x).toBeGreaterThan(belt.startPx.x);

      const leftEnd = beltPosition(belt, "left", halfRideMs);
      expect(leftEnd.active).toBe(false);
      expect(leftEnd.progress).toBe(1);
      expect(leftEnd.x).toBe(belt.startPx.x);
      expect(leftEnd.y).toBe(belt.startPx.y);

      // Before spawn is inactive and clamped to spawnPx
      const beforeSpawn = computeBeltPositionAtTime(belt, 5000, 2000, "left");
      expect(beforeSpawn.active).toBe(false);
      expect(beforeSpawn.x).toBe(belt.spawnPx.x);
      expect(beforeSpawn.y).toBe(belt.spawnPx.y);
    });

    it("produces symmetric positions around belt.spawnPx for left and right rides", () => {
      const speedPxPerMs = belt.lengthPx / CONVEYOR_RIDE_DURATION_MS;

      for (const elapsedMs of [0, 500, 1500, 3000, 3750, 6000, 7499, 7500]) {
        const right = beltPosition(belt, "right", elapsedMs);
        const left = beltPosition(belt, "left", elapsedMs);

        const rightDelta = right.x - belt.spawnPx.x;
        const leftDelta = belt.spawnPx.x - left.x;
        expect(rightDelta).toBeCloseTo(leftDelta, 6);
        expect(rightDelta).toBeCloseTo(Math.min(belt.lengthPx / 2, elapsedMs * speedPxPerMs), 6);
        expect(right.y).toBe(belt.spawnPx.y);
        expect(left.y).toBe(belt.spawnPx.y);
        expect(right.progress).toBeCloseTo(left.progress, 6);
        expect(right.active).toBe(left.active);
      }
    });

    it("alternates directions by spawn index (even right, odd left), including negative pre-seeded indices", () => {
      expect(resolveBeltDirection(-4)).toBe("right");
      expect(resolveBeltDirection(-3)).toBe("left");
      expect(resolveBeltDirection(-2)).toBe("right");
      expect(resolveBeltDirection(-1)).toBe("left");
      expect(resolveBeltDirection(0)).toBe("right");
      expect(resolveBeltDirection(1)).toBe("left");
      expect(resolveBeltDirection(2)).toBe("right");
      expect(resolveBeltDirection(3)).toBe("left");
    });

    it("is deterministic, pre-seeded at t=0, stable across item ids, and separates opposite-moving spawns cleanly", () => {
      // Pre-seeded at t = 0 with both halves populated
      const atZero = computeBeltScheduleAtTime(belt, 0);
      expect(atZero).toEqual(computeBeltScheduleAtTime(belt, 0));
      expect(atZero.length).toBeGreaterThanOrEqual(2);
      expect(atZero.some((item) => item.direction === "right")).toBe(true);
      expect(atZero.some((item) => item.direction === "left")).toBe(true);

      // Item ids and attributes remain stable while riding across timestamps
      const atOneSec = computeBeltScheduleAtTime(belt, 1000);
      const sharedIds = atZero.filter((z) => atOneSec.some((o) => o.id === z.id));
      expect(sharedIds.length).toBeGreaterThanOrEqual(2);
      for (const prev of sharedIds) {
        const next = atOneSec.find((o) => o.id === prev.id)!;
        expect(next.spawnIndex).toBe(prev.spawnIndex);
        expect(next.direction).toBe(prev.direction);
        expect(next.speciesId).toBe(prev.speciesId);
        expect(next.rarityId).toBe(prev.rarityId);
        expect(next.price).toBe(prev.price);
        if (prev.direction === "right") {
          expect(next.position.x).toBeGreaterThan(prev.position.x);
        } else {
          expect(next.position.x).toBeLessThan(prev.position.x);
        }
      }

      // Sweep a full 15s cycle to verify pricing, alternating direction, rarity variety & minimum center gap
      let seenLegendary = false;
      let minCenterGapPx = Number.POSITIVE_INFINITY;
      for (let nowMs = 0; nowMs <= CONVEYOR_RIDE_DURATION_MS; nowMs += 250) {
        const items = computeBeltScheduleAtTime(belt, nowMs);
        expect(items.length).toBeGreaterThan(0);
        expect(items.length).toBeLessThanOrEqual(CONVEYOR_MAX_VISIBLE_ITEMS);

        for (const item of items) {
          const expectedPrice =
            SPECIES_BY_ID[item.speciesId].basePrice *
            RARITY_BY_ID[item.rarityId].priceMultiplier;
          expect(item.price).toBe(expectedPrice);
          expect(item.direction).toBe(resolveBeltDirection(item.spawnIndex));
          expect(item.position.direction).toBe(item.direction);
          expect(item.position.x).toBeGreaterThanOrEqual(belt.startPx.x);
          expect(item.position.x).toBeLessThanOrEqual(belt.endPx.x);
          if (item.rarityId === 3) seenLegendary = true;
        }

        // Adjacent spawns are separated by CONVEYOR_SPAWN_INTERVAL_MS and opposite directions
        for (let i = 1; i < items.length; i += 1) {
          expect(items[i].spawnTimeMs - items[i - 1].spawnTimeMs).toBe(
            CONVEYOR_SPAWN_INTERVAL_MS,
          );
          expect(items[i].direction).not.toBe(items[i - 1].direction);
        }

        // Pairwise separation across every active item on the belt
        for (let i = 0; i < items.length; i += 1) {
          for (let j = i + 1; j < items.length; j += 1) {
            minCenterGapPx = Math.min(
              minCenterGapPx,
              Math.abs(items[i].position.x - items[j].position.x),
            );
          }
        }
      }

      expect(seenLegendary).toBe(true);
      const expectedMinGapPx =
        (belt.lengthPx / CONVEYOR_RIDE_DURATION_MS) * CONVEYOR_SPAWN_INTERVAL_MS;
      expect(minCenterGapPx).toBeCloseTo(expectedMinGapPx, 4);
      expect(minCenterGapPx).toBeCloseTo(224, 4);
    });

    it("applies a ~300 ms drop-and-settle at spawn, disables it under reduced motion, and tucks at both exits", () => {
      const startDrop = computeBeltCreatureMotion(0, 0, false);
      expect(startDrop.offsetY).toBeGreaterThan(1.0);

      const impactSquash = computeBeltCreatureMotion(BELT_DROP_DURATION_MS * 0.78, 0.03, false);
      expect(impactSquash.offsetY).toBe(0);
      expect(impactSquash.scaleX).toBeGreaterThan(1);
      expect(impactSquash.scaleY).toBeLessThan(1);

      const settled = computeBeltCreatureMotion(BELT_DROP_DURATION_MS, 0.04, false);
      expect(settled).toEqual({ offsetY: 0, scaleX: 1, scaleY: 1, tagOpacity: 1 });

      // No drop-and-settle under prefers-reduced-motion
      const reducedStart = computeBeltCreatureMotion(0, 0, true);
      expect(reducedStart).toEqual({ offsetY: 0, scaleX: 1, scaleY: 1, tagOpacity: 1 });
      const reducedMidDrop = computeBeltCreatureMotion(120, 0.016, true);
      expect(reducedMidDrop).toEqual({ offsetY: 0, scaleX: 1, scaleY: 1, tagOpacity: 1 });

      // Smooth chute-entry tuck & tag fade near exit
      const nearExit = computeBeltCreatureMotion(7350, 0.98, false);
      expect(nearExit.scaleX).toBeLessThan(0.75);
      expect(nearExit.tagOpacity).toBeLessThan(0.4);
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
