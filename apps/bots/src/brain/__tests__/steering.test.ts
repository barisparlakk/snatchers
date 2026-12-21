import {
  ARENA_CONTRACT,
  MAX_MOVES_PER_WINDOW,
  getMaxRollingDistancePx,
  getMaxStepPx,
  validateMove,
  type BaseAccessState,
  type MoveValidationContext,
  type MoveWindowEntry,
  type PointPx,
} from "shared";
import { describe, expect, it } from "vitest";
import { createRng, steerToward } from "../index.js";

describe("10 Hz validated steering", () => {
  it("property test: 10,000 random steering calls never emit a move validateMove rejects", () => {
    const rng = createRng(20261221);
    let emittedMoves = 0;
    let fallbackMoves = 0;
    let blockedCount = 0;

    for (let i = 0; i < 10_000; i += 1) {
      const from: PointPx = {
        x: Math.floor(rng() * ARENA_CONTRACT.widthPx),
        y: Math.floor(rng() * ARENA_CONTRACT.heightPx),
      };
      const waypoint: PointPx = {
        x: Math.floor(rng() * ARENA_CONTRACT.widthPx),
        y: Math.floor(rng() * ARENA_CONTRACT.heightPx),
      };
      const playerBaseIndex = Math.floor(rng() * 6);
      const carrying = rng() < 0.4;
      const nowSlot = 500 + Math.floor(rng() * 2000);
      const stunnedUntilSlot = rng() < 0.05 ? nowSlot + 10 : nowSlot - 5;

      const bases: BaseAccessState[] = [];
      for (let b = 0; b < 6; b += 1) {
        bases.push({
          baseIndex: b,
          active: rng() > 0.1,
          lockUntilSlot: rng() < 0.35 ? nowSlot + 200 : nowSlot - 10,
        });
      }

      // Generate random recent move history within rolling window
      const recentMoves: MoveWindowEntry[] = [];
      const historyLen = Math.floor(rng() * 14);
      for (let h = 0; h < historyLen; h += 1) {
        recentMoves.push({
          slot: nowSlot - Math.floor(rng() * 22),
          distPx: 5 + Math.floor(rng() * 22),
        });
      }

      const ctx: MoveValidationContext = {
        playerBaseIndex,
        carrying,
        stunnedUntilSlot,
        nowSlot,
        bases,
        rateLimit: {
          nowSlot,
          recentMoves,
          msPerSlot: 50,
        },
        arena: ARENA_CONTRACT,
      };

      const res = steerToward(from, waypoint, ctx);
      if (res.kind === "move") {
        emittedMoves += 1;
        if (res.usedFallback) fallbackMoves += 1;
        const check = validateMove(from, res.to, ctx);
        expect(check).toEqual({ ok: true });
        const dx = res.to.x - from.x;
        const dy = res.to.y - from.y;
        const maxStep = getMaxStepPx(carrying);
        expect(dx * dx + dy * dy).toBeLessThanOrEqual(maxStep * maxStep);
        expect(dx !== 0 || dy !== 0).toBe(true);
      } else if (res.kind === "blocked") {
        blockedCount += 1;
      }
    }

    expect(emittedMoves).toBeGreaterThan(2000);
    expect(fallbackMoves).toBeGreaterThan(50);
    expect(blockedCount).toBeGreaterThan(100);
  });

  it("slides along the open axis when a straight diagonal step hits a wall or locked door", () => {
    // Standing just below top-base-0 wall (y = 292 is plaza, y = 287 is wall at x = 336)
    const from: PointPx = { x: 336, y: 292 };
    const waypoint: PointPx = { x: 384, y: 250 }; // diagonal up-right across wall corner
    const ctx: MoveValidationContext = {
      playerBaseIndex: 1,
      carrying: false,
      nowSlot: 100,
      arena: ARENA_CONTRACT,
    };

    const res = steerToward(from, waypoint, ctx);
    expect(res.kind).toBe("move");
    if (res.kind === "move") {
      expect(res.usedFallback).toBe(true);
      expect(validateMove(from, res.to, ctx)).toEqual({ ok: true });
      // Should slide rightward along +x toward the door opening
      expect(res.to.x).toBeGreaterThan(from.x);
    }
  });

  it("respects rolling distance and move-count budgets without emitting TooFast moves", () => {
    const from: PointPx = { x: 960, y: 640 };
    const waypoint: PointPx = { x: 1100, y: 640 };
    const nowSlot = 200;

    // 1. Exhausted move count (12 moves in window)
    const fullCountMoves: MoveWindowEntry[] = Array.from(
      { length: MAX_MOVES_PER_WINDOW },
      (_, idx) => ({ slot: nowSlot - idx, distPx: 10 }),
    );
    const ctxCount: MoveValidationContext = {
      carrying: false,
      nowSlot,
      rateLimit: { nowSlot, recentMoves: fullCountMoves, msPerSlot: 50 },
    };
    expect(steerToward(from, waypoint, ctxCount)).toEqual({
      kind: "blocked",
      reason: "TooFast",
      needsRepath: false,
    });

    // 2. Partial distance budget remaining while carrying (only 7 px left out of 180)
    const carryingMax = getMaxRollingDistancePx(true);
    const almostFullDist: MoveWindowEntry[] = [
      { slot: nowSlot - 2, distPx: carryingMax - 7 },
    ];
    const ctxDist: MoveValidationContext = {
      carrying: true,
      nowSlot,
      rateLimit: { nowSlot, recentMoves: almostFullDist, msPerSlot: 50 },
    };
    const res = steerToward(from, waypoint, ctxDist);
    expect(res.kind).toBe("move");
    if (res.kind === "move") {
      expect(res.to.x - from.x).toBeLessThanOrEqual(7);
      expect(validateMove(from, res.to, ctxDist)).toEqual({ ok: true });
    }
  });
});
