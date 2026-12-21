import { describe, expect, it } from "vitest";
import { BASE_SPEED_PX_PER_SEC } from "shared";
import { ARENA_CONTRACT } from "../render/arenaData";
import type { BaseRenderState, PlayerRenderState } from "../render/types";
import {
  CAMERA_PAN_MARGIN_X_TILES,
  CAMERA_PAN_MARGIN_Y_TILES,
  FREE_PAN_SPEED_MULTIPLIER,
  FREE_PAN_SPEED_PX_PER_SEC,
  clampCameraPx,
  computeCameraBoundsPx,
  getPlazaCenterPx,
  resolveBaseLockStates,
  resolveLocalPlayer,
  resolvePlayQuality,
  resolvePlayersWithLocal,
  stepFreeCameraPan,
} from "./liveCamera";

describe("render3d live camera & state helpers", () => {
  describe("computeCameraBoundsPx & clampCameraPx", () => {
    it("derives arena bounds using CameraRig margins and stays strictly within arena dimensions", () => {
      const bounds = computeCameraBoundsPx(ARENA_CONTRACT);
      expect(bounds.minX).toBe(CAMERA_PAN_MARGIN_X_TILES * ARENA_CONTRACT.tileSize);
      expect(bounds.maxX).toBe(ARENA_CONTRACT.widthPx - bounds.minX);
      expect(bounds.minY).toBe(CAMERA_PAN_MARGIN_Y_TILES * ARENA_CONTRACT.tileSize);
      expect(bounds.maxY).toBe(ARENA_CONTRACT.heightPx - bounds.minY);
      expect(bounds.minX).toBeGreaterThanOrEqual(0);
      expect(bounds.maxX).toBeLessThanOrEqual(ARENA_CONTRACT.widthPx);
      expect(bounds.minY).toBeGreaterThanOrEqual(0);
      expect(bounds.maxY).toBeLessThanOrEqual(ARENA_CONTRACT.heightPx);
    });

    it("clamps out-of-bounds and non-finite positions safely", () => {
      const bounds = computeCameraBoundsPx(ARENA_CONTRACT);
      expect(clampCameraPx({ x: -500, y: -200 }, bounds)).toEqual({
        x: bounds.minX,
        y: bounds.minY,
      });
      expect(clampCameraPx({ x: 99999, y: 99999 }, bounds)).toEqual({
        x: bounds.maxX,
        y: bounds.maxY,
      });
      expect(clampCameraPx({ x: Number.NaN, y: Number.POSITIVE_INFINITY }, bounds)).toEqual({
        x: (bounds.minX + bounds.maxX) / 2,
        y: (bounds.minY + bounds.maxY) / 2,
      });
    });
  });

  describe("stepFreeCameraPan", () => {
    it("pans at BASE_SPEED_PX_PER_SEC * 1.8 px/s and clamps delta to 100ms", () => {
      expect(FREE_PAN_SPEED_MULTIPLIER).toBe(1.8);
      expect(FREE_PAN_SPEED_PX_PER_SEC).toBeCloseTo(BASE_SPEED_PX_PER_SEC * 1.8, 5);

      const start = getPlazaCenterPx(ARENA_CONTRACT);
      const nextRight = stepFreeCameraPan(start, { x: 1, y: 0 }, 50, ARENA_CONTRACT);
      expect(nextRight.x).toBeCloseTo(start.x + FREE_PAN_SPEED_PX_PER_SEC * 0.05, 5);
      expect(nextRight.y).toBeCloseTo(start.y, 5);

      // Diagonal vector with unit length moves by step / sqrt(2) on each axis
      const diag = 1 / Math.SQRT2;
      const nextDiag = stepFreeCameraPan(start, { x: diag, y: -diag }, 50, ARENA_CONTRACT);
      expect(nextDiag.x).toBeCloseTo(start.x + FREE_PAN_SPEED_PX_PER_SEC * 0.05 * diag, 5);
      expect(nextDiag.y).toBeCloseTo(start.y - FREE_PAN_SPEED_PX_PER_SEC * 0.05 * diag, 5);

      // Huge deltaMs is capped at 100ms per frame so tab-switch does not teleport across arena
      const capped = stepFreeCameraPan(start, { x: 1, y: 0 }, 5000, ARENA_CONTRACT);
      expect(capped.x).toBeCloseTo(start.x + FREE_PAN_SPEED_PX_PER_SEC * 0.1, 5);

      // Zero or negative deltaMs leaves position unchanged (clamped to bounds)
      expect(stepFreeCameraPan(start, { x: 1, y: 1 }, 0, ARENA_CONTRACT)).toEqual(start);
      expect(stepFreeCameraPan(start, { x: 1, y: 1 }, -16, ARENA_CONTRACT)).toEqual(start);
    });

    it("clamps panning at all four arena edges", () => {
      const bounds = computeCameraBoundsPx(ARENA_CONTRACT);
      const nearWest = { x: bounds.minX + 2, y: bounds.minY + 2 };
      const clampedNW = stepFreeCameraPan(nearWest, { x: -1, y: -1 }, 100, ARENA_CONTRACT);
      expect(clampedNW).toEqual({ x: bounds.minX, y: bounds.minY });

      const nearEast = { x: bounds.maxX - 2, y: bounds.maxY - 2 };
      const clampedSE = stepFreeCameraPan(nearEast, { x: 1, y: 1 }, 100, ARENA_CONTRACT);
      expect(clampedSE).toEqual({ x: bounds.maxX, y: bounds.maxY });
    });
  });

  describe("resolvePlayersWithLocal & resolveLocalPlayer", () => {
    const samplePlayers: readonly PlayerRenderState[] = [
      { id: "p1", name: "Nova", baseIndex: 0, x: 400, y: 400 },
      { id: "p2", name: "Kip", baseIndex: 3, x: 900, y: 700, isLocal: true },
    ];

    it("overrides isLocal strictly by localPlayerId when set", () => {
      const resolved = resolvePlayersWithLocal(samplePlayers, "p1");
      expect(resolved[0].isLocal).toBe(true);
      expect(resolved[1].isLocal).toBe(false);
      expect(resolveLocalPlayer(resolved)?.id).toBe("p1");
    });

    it("clears all isLocal flags when explicitly detached via setLocalPlayerId(null)", () => {
      const resolved = resolvePlayersWithLocal(samplePlayers, null, true);
      expect(resolved.every((p) => p.isLocal === false)).toBe(true);
      expect(resolveLocalPlayer(resolved)).toBeNull();
    });

    it("preserves caller isLocal flags when localPlayerId was never explicitly set", () => {
      const resolved = resolvePlayersWithLocal(samplePlayers, null, false);
      expect(resolved[0].isLocal).toBe(false);
      expect(resolved[1].isLocal).toBe(true);
      expect(resolveLocalPlayer(resolved)?.baseIndex).toBe(3);
    });
  });

  describe("resolveBaseLockStates", () => {
    it("defaults to all unlocked in live mode and single locked base in diorama mode", () => {
      const liveDefault = resolveBaseLockStates(ARENA_CONTRACT, null, null);
      expect(liveDefault).toHaveLength(ARENA_CONTRACT.bases.length);
      expect(liveDefault.every((b) => b.locked === false)).toBe(true);

      const dioramaDefault = resolveBaseLockStates(ARENA_CONTRACT, null, 1);
      expect(dioramaDefault.filter((b) => b.locked).map((b) => b.baseIndex)).toEqual([1]);
    });

    it("locks only active bases with lockRemainingMs > 0 when live base states are provided", () => {
      const states = new Map<number, BaseRenderState>([
        [0, { baseIndex: 0, active: true, lockRemainingMs: 0 }],
        [2, { baseIndex: 2, active: true, lockRemainingMs: 12000 }],
        [4, { baseIndex: 4, active: false, lockRemainingMs: 8000 }],
        [5, { baseIndex: 5, active: true, lockRemainingMs: 500 }],
      ]);
      const resolved = resolveBaseLockStates(ARENA_CONTRACT, states, 1);
      expect(resolved.filter((b) => b.locked).map((b) => b.baseIndex)).toEqual([2, 5]);
    });
  });

  describe("resolvePlayQuality", () => {
    it("returns low when ?q=low or coarse pointer matches, else high", () => {
      expect(resolvePlayQuality("", false)).toBe("high");
      expect(resolvePlayQuality("?mock=1", false)).toBe("high");
      expect(resolvePlayQuality("?q=high", false)).toBe("high");
      expect(resolvePlayQuality("?q=low", false)).toBe("low");
      expect(resolvePlayQuality("?mock=1&q=low", false)).toBe("low");
      expect(resolvePlayQuality("", true)).toBe("low");
      expect(resolvePlayQuality("?mock=1", true)).toBe("low");
    });
  });
});
