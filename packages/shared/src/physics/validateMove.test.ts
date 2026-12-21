import { describe, expect, it } from "vitest";
import { ARENA_CONTRACT, isWallPx } from "../arena/arenaData.js";
import {
  BASE_SPEED_PX_PER_SEC,
  CARRYING_SPEED_PX_PER_SEC,
  CARRYING_SPEED_RATIO,
  MAX_STEP_PX,
} from "../constants.js";
import {
  DEVNET_ER_SLOT_TIME_MS,
  LOCAL_ER_SLOT_TIME_MS,
  MAX_MOVES_PER_WINDOW,
  MAX_ROLLING_DIST_BASE_PX,
  MAX_ROLLING_DIST_CARRYING_PX,
  MAX_STEP_BASE_PX,
  MAX_STEP_CARRYING_PX,
  ROLLING_DISTANCE_HEADROOM,
  LocalMovementController,
  createLocalMovementState,
  crossedBaseLineInward,
  crossesWall,
  getMoveWindowSlots,
  isInsideBase,
  isqrt,
  recordAcceptedMove,
  stepLocalMovement,
  validateMove,
  type MoveValidationContext,
  type MoveValidationResult,
  type MoveWindowEntry,
  type PointPx,
} from "./index.js";

const CARRY_DIAG_DX = Math.floor(MAX_STEP_CARRYING_PX * 0.6);
const CARRY_DIAG_DY = isqrt(
  MAX_STEP_CARRYING_PX * MAX_STEP_CARRYING_PX - CARRY_DIAG_DX * CARRY_DIAG_DX,
);
const CARRY_OVER_BASE_VALID_PX = Math.min(
  MAX_STEP_BASE_PX,
  Math.max(
    MAX_STEP_CARRYING_PX + 1,
    Math.floor((MAX_STEP_CARRYING_PX + MAX_STEP_BASE_PX) / 2),
  ),
);

function buildMovesSummingTo(totalDistPx: number, count: number, startSlot = 100): MoveWindowEntry[] {
  const baseDist = Math.floor(totalDistPx / count);
  const remainder = totalDistPx - baseDist * count;
  return Array.from({ length: count }, (_, idx) => ({
    slot: startSlot + idx,
    distPx: baseDist + (idx < remainder ? 1 : 0),
  }));
}

interface ValidateMoveCase {
  readonly name: string;
  readonly from: PointPx;
  readonly to: PointPx;
  readonly ctx?: MoveValidationContext;
  readonly expected: MoveValidationResult;
}

// Reference arena coordinates from packages/shared/map/arena.json:
// - Plaza center: (960, 640)
// - Base 0 (top-left): outer x=256..512 y=96..288, interior x=288..480 y=128..256, door x=352..416 y=256..288, line y=272
// - Base 1 (top-mid):  outer x=832..1088 y=96..288, interior x=864..1056 y=128..256, door x=928..992 y=256..288, line y=272
// - Base 3 (bot-left): outer x=256..512 y=992..1184, interior x=288..480 y=1024..1152, door x=352..416 y=992..1024, line y=1008

const VALIDATE_MOVE_CASES: readonly ValidateMoveCase[] = [
  // --- Stunned ---
  {
    name: "rejects move when stunned flag is true",
    from: { x: 960, y: 640 },
    to: { x: 964, y: 640 },
    ctx: { stunned: true },
    expected: { ok: false, reason: "Stunned" },
  },
  {
    name: "rejects zero-distance move when stunned",
    from: { x: 960, y: 640 },
    to: { x: 960, y: 640 },
    ctx: { stunned: true },
    expected: { ok: false, reason: "Stunned" },
  },
  {
    name: "rejects move when nowSlot < stunnedUntilSlot",
    from: { x: 960, y: 640 },
    to: { x: 965, y: 640 },
    ctx: { nowSlot: 100, stunnedUntilSlot: 130 },
    expected: { ok: false, reason: "Stunned" },
  },
  {
    name: "allows move once nowSlot === stunnedUntilSlot",
    from: { x: 960, y: 640 },
    to: { x: 965, y: 640 },
    ctx: { nowSlot: 130, stunnedUntilSlot: 130 },
    expected: { ok: true },
  },

  // --- Step distance (TooFast) ---
  {
    name: "allows horizontal step at exact unencumbered max (32 px)",
    from: { x: 960, y: 640 },
    to: { x: 992, y: 640 },
    expected: { ok: true },
  },
  {
    name: "allows vertical step at exact unencumbered max (32 px)",
    from: { x: 960, y: 640 },
    to: { x: 960, y: 608 },
    expected: { ok: true },
  },
  {
    name: "allows diagonal step within unencumbered squared bound (22^2 + 23^2 = 1013 <= 1024)",
    from: { x: 960, y: 640 },
    to: { x: 982, y: 663 },
    expected: { ok: true },
  },
  {
    name: "rejects horizontal step 1 px over unencumbered max (33 px)",
    from: { x: 960, y: 640 },
    to: { x: 993, y: 640 },
    expected: { ok: false, reason: "TooFast" },
  },
  {
    name: "rejects diagonal step just over unencumbered squared bound (32^2 + 1^2 = 1025 > 1024)",
    from: { x: 960, y: 640 },
    to: { x: 992, y: 641 },
    expected: { ok: false, reason: "TooFast" },
  },
  {
    name: "rejects diagonal step (23, 23) over unencumbered max (1058 > 1024)",
    from: { x: 960, y: 640 },
    to: { x: 983, y: 663 },
    expected: { ok: false, reason: "TooFast" },
  },
  {
    name: `allows carrying step at exact provisional carrying max (${MAX_STEP_CARRYING_PX} px)`,
    from: { x: 960, y: 640 },
    to: { x: 960 + MAX_STEP_CARRYING_PX, y: 640 },
    ctx: { carrying: true },
    expected: { ok: true },
  },
  {
    name: `allows carrying diagonal within squared bound (${CARRY_DIAG_DX}^2 + ${CARRY_DIAG_DY}^2 = ${CARRY_DIAG_DX * CARRY_DIAG_DX + CARRY_DIAG_DY * CARRY_DIAG_DY} <= ${MAX_STEP_CARRYING_PX * MAX_STEP_CARRYING_PX})`,
    from: { x: 960, y: 640 },
    to: { x: 960 + CARRY_DIAG_DX, y: 640 + CARRY_DIAG_DY },
    ctx: { carrying: true },
    expected: { ok: true },
  },
  {
    name: `rejects carrying step 1 px over carrying max (${MAX_STEP_CARRYING_PX + 1} px)`,
    from: { x: 960, y: 640 },
    to: { x: 960 + MAX_STEP_CARRYING_PX + 1, y: 640 },
    ctx: { carrying: true },
    expected: { ok: false, reason: "TooFast" },
  },
  {
    name: `rejects carrying step of ${CARRY_OVER_BASE_VALID_PX} px even though valid unencumbered`,
    from: { x: 960, y: 640 },
    to: { x: 960 + CARRY_OVER_BASE_VALID_PX, y: 640 },
    ctx: { carrying: true },
    expected: { ok: false, reason: "TooFast" },
  },

  // --- Static wall edges (InWall) ---
  {
    name: "allows stepping right up to outer west perimeter wall edge (x = 32)",
    from: { x: 40, y: 400 },
    to: { x: 32, y: 400 },
    expected: { ok: true },
  },
  {
    name: "rejects stepping 1 px into outer west perimeter wall (x = 31)",
    from: { x: 40, y: 400 },
    to: { x: 31, y: 400 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "rejects stepping into outer north perimeter wall (y = 31)",
    from: { x: 400, y: 40 },
    to: { x: 400, y: 31 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "allows stepping to outer east/south walkable edge (1887, 1247)",
    from: { x: 1870, y: 1240 },
    to: { x: 1887, y: 1247 },
    expected: { ok: true },
  },
  {
    name: "rejects stepping into outer east perimeter wall (x = 1888)",
    from: { x: 1880, y: 1240 },
    to: { x: 1888, y: 1240 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "rejects stepping into outer south perimeter wall (y = 1248)",
    from: { x: 1880, y: 1240 },
    to: { x: 1880, y: 1248 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "rejects out-of-bounds negative coordinates",
    from: { x: 10, y: 400 },
    to: { x: -1, y: 400 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "rejects out-of-bounds x >= widthPx",
    from: { x: 1910, y: 400 },
    to: { x: 1920, y: 400 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "allows stepping flush outside base 0 west wall (x = 255)",
    from: { x: 240, y: 192 },
    to: { x: 255, y: 192 },
    expected: { ok: true },
  },
  {
    name: "rejects stepping 1 px into base 0 west wall (x = 256)",
    from: { x: 255, y: 192 },
    to: { x: 256, y: 192 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "allows stepping to base 0 door left edge tile (x = 352, y = 287)",
    from: { x: 352, y: 288 },
    to: { x: 352, y: 287 },
    expected: { ok: true },
  },
  {
    name: "rejects stepping into base 0 door jamb left wall (x = 351, y = 287)",
    from: { x: 351, y: 288 },
    to: { x: 351, y: 287 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "allows stepping to base 0 door right edge tile (x = 415, y = 287)",
    from: { x: 415, y: 288 },
    to: { x: 415, y: 287 },
    expected: { ok: true },
  },
  {
    name: "rejects stepping into base 0 door jamb right wall (x = 416, y = 287)",
    from: { x: 416, y: 288 },
    to: { x: 416, y: 287 },
    expected: { ok: false, reason: "InWall" },
  },
  {
    name: "rejects non-integer pixel coordinates",
    from: { x: 960, y: 640 },
    to: { x: 960.5, y: 640 },
    expected: { ok: false, reason: "InWall" },
  },

  // --- Door lines & locked vs unlocked rival bases (Top Base 1: y = 272) ---
  {
    name: "allows entering unlocked rival top base across door line",
    from: { x: 960, y: 273 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: false }],
    },
    expected: { ok: true },
  },
  {
    name: "allows walking flush up to locked rival top base door line (y = 273)",
    from: { x: 960, y: 285 },
    to: { x: 960, y: 273 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "allows sliding horizontally outside locked rival top base door line",
    from: { x: 940, y: 273 },
    to: { x: 965, y: 273 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "rejects crossing locked rival top base door line inward (y: 273 -> 272)",
    from: { x: 960, y: 273 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "rejects crossing locked rival top base door at left edge (x = 928)",
    from: { x: 928, y: 273 },
    to: { x: 928, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "rejects crossing locked rival top base door at right edge (x = 991)",
    from: { x: 991, y: 273 },
    to: { x: 991, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "rejects jumping straight into locked rival top base interior (y: 280 -> 255)",
    from: { x: 960, y: 280 },
    to: { x: 960, y: 255 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "rejects entering rival top base when locked via slot (nowSlot < lockUntilSlot)",
    from: { x: 960, y: 273 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      nowSlot: 500,
      bases: [{ baseIndex: 1, active: true, lockUntilSlot: 501 }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "allows entering rival top base once lock slot expires (nowSlot === lockUntilSlot)",
    from: { x: 960, y: 273 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      nowSlot: 501,
      bases: [{ baseIndex: 1, active: true, lockUntilSlot: 501 }],
    },
    expected: { ok: true },
  },

  // --- Own base while locked ---
  {
    name: "allows entering OWN top base while its lock is active",
    from: { x: 960, y: 273 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 1,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "allows jumping straight into OWN locked base interior",
    from: { x: 960, y: 280 },
    to: { x: 960, y: 255 },
    ctx: {
      playerBaseIndex: 1,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },

  // --- Intruder already inside when lock starts ---
  {
    name: "allows intruder already inside locked rival base to maneuver inside",
    from: { x: 960, y: 192 },
    to: { x: 960, y: 220 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "allows intruder already inside locked rival base to reach door line",
    from: { x: 960, y: 255 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "allows intruder already inside locked rival base to exit outward",
    from: { x: 960, y: 272 },
    to: { x: 960, y: 273 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    },
    expected: { ok: true },
  },

  // --- Bottom Base 3 (door.line.y1 = 1008, inwardNormal.y = +1) ---
  {
    name: "allows entering unlocked rival bottom base across door line",
    from: { x: 384, y: 1007 },
    to: { x: 384, y: 1008 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 3, active: true, locked: false }],
    },
    expected: { ok: true },
  },
  {
    name: "allows stepping flush outside locked rival bottom base door line (y = 1007)",
    from: { x: 384, y: 995 },
    to: { x: 384, y: 1007 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 3, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "rejects crossing locked rival bottom base door line inward (y: 1007 -> 1008)",
    from: { x: 384, y: 1007 },
    to: { x: 384, y: 1008 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 3, active: true, locked: true }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "rejects jumping straight into locked rival bottom base interior (y: 1000 -> 1025)",
    from: { x: 384, y: 1000 },
    to: { x: 384, y: 1025 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 3, active: true, locked: true }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
  {
    name: "allows entering OWN locked bottom base",
    from: { x: 384, y: 1007 },
    to: { x: 384, y: 1008 },
    ctx: {
      playerBaseIndex: 3,
      bases: [{ baseIndex: 3, active: true, locked: true }],
    },
    expected: { ok: true },
  },
  {
    name: "allows intruder already inside locked bottom base to exit outward",
    from: { x: 384, y: 1008 },
    to: { x: 384, y: 1007 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 3, active: true, locked: true }],
    },
    expected: { ok: true },
  },

  // --- Inactive (empty seat) base ---
  {
    name: "rejects entering inactive empty-seat base even when unlocked",
    from: { x: 960, y: 273 },
    to: { x: 960, y: 272 },
    ctx: {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: false, locked: false }],
    },
    expected: { ok: false, reason: "DoorLocked" },
  },
];

describe("validateMove table-driven suite", () => {
  it.each(VALIDATE_MOVE_CASES)("$name", ({ from, to, ctx, expected }) => {
    expect(validateMove(from, to, ctx)).toEqual(expected);
  });
});

describe("physics constants and S-SP1 rolling rate-limit & distance budget", () => {
  it("matches shared config and S-SP1 §5 provisional constants", () => {
    expect(MAX_STEP_BASE_PX).toBe(MAX_STEP_PX);
    expect(MAX_STEP_CARRYING_PX).toBe(Math.ceil(MAX_STEP_PX * CARRYING_SPEED_RATIO));
    expect(MAX_MOVES_PER_WINDOW).toBe(12);
    expect(MAX_ROLLING_DIST_BASE_PX).toBe(
      Math.round(BASE_SPEED_PX_PER_SEC * ROLLING_DISTANCE_HEADROOM),
    );
    expect(MAX_ROLLING_DIST_CARRYING_PX).toBe(
      Math.round(CARRYING_SPEED_PX_PER_SEC * ROLLING_DISTANCE_HEADROOM),
    );
    expect(getMoveWindowSlots(DEVNET_ER_SLOT_TIME_MS)).toBe(100);
    expect(getMoveWindowSlots(LOCAL_ER_SLOT_TIME_MS)).toBe(20);
  });

  it("computes exact integer square root matching Rust u32::isqrt", () => {
    expect(isqrt(0)).toBe(0);
    expect(isqrt(1)).toBe(1);
    expect(isqrt(399)).toBe(19);
    expect(isqrt(400)).toBe(20);
    expect(isqrt(1023)).toBe(31);
    expect(isqrt(1024)).toBe(32);
    expect(isqrt(1025)).toBe(32);
  });

  it("allows 12 burst moves up to 240 px in 1.0 s window (0-slot gap allowed) and rejects 13th", () => {
    const windowSlots = getMoveWindowSlots(DEVNET_ER_SLOT_TIME_MS); // 100
    let recent: MoveWindowEntry[] = [];
    let pos: PointPx = { x: 500, y: 640 };

    // 12 moves of 20 px = 240 px, arriving with tight burst spacing (including 0-slot gap)
    for (let i = 0; i < 12; i += 1) {
      const slot = 1000 + Math.floor(i / 2); // pairs arrive in identical slot
      const next: PointPx = { x: pos.x + 20, y: pos.y };
      const res = validateMove(pos, next, {
        rateLimit: { nowSlot: slot, recentMoves: recent, windowSlots },
      });
      expect(res).toEqual({ ok: true });
      recent = recordAcceptedMove(recent, slot, pos, next, windowSlots);
      pos = next;
    }

    // 13th move within window fails even with 0 px step
    expect(
      validateMove(pos, pos, {
        rateLimit: { nowSlot: 1050, recentMoves: recent, windowSlots },
      }),
    ).toEqual({ ok: false, reason: "TooFast" });

    // Once first pair at slot 1000 expires at slot 1100, a new move passes
    expect(
      validateMove(pos, { x: pos.x + 20, y: pos.y }, {
        rateLimit: { nowSlot: 1100, recentMoves: recent, windowSlots },
      }),
    ).toEqual({ ok: true });
  });

  it("enforces rolling unencumbered cap and immediate carrying cap", () => {
    const windowSlots = getMoveWindowSlots(LOCAL_ER_SLOT_TIME_MS);
    const remainingCarryPx = 4;
    const usedPx = MAX_ROLLING_DIST_CARRYING_PX - remainingCarryPx;
    const recentCount = Math.min(
      MAX_MOVES_PER_WINDOW - 2,
      Math.max(1, Math.ceil(usedPx / MAX_STEP_CARRYING_PX)),
    );
    const recent = buildMovesSummingTo(usedPx, recentCount);

    // Unencumbered: still well under MAX_ROLLING_DIST_BASE_PX -> ok
    const unencumberedStepPx = Math.min(
      MAX_STEP_BASE_PX,
      MAX_ROLLING_DIST_BASE_PX - usedPx,
    );
    expect(unencumberedStepPx).toBeGreaterThan(remainingCarryPx);
    expect(
      validateMove({ x: 700, y: 640 }, { x: 700 + unencumberedStepPx, y: 640 }, {
        carrying: false,
        rateLimit: { nowSlot: 110, recentMoves: recent, windowSlots },
      }),
    ).toEqual({ ok: true });

    // Carrying: immediately tightened to MAX_ROLLING_DIST_CARRYING_PX -> exact ok, +1 px TooFast
    expect(
      validateMove({ x: 700, y: 640 }, { x: 700 + remainingCarryPx, y: 640 }, {
        carrying: true,
        rateLimit: { nowSlot: 110, recentMoves: recent, windowSlots },
      }),
    ).toEqual({ ok: true });

    expect(
      validateMove({ x: 700, y: 640 }, { x: 700 + remainingCarryPx + 1, y: 640 }, {
        carrying: true,
        rateLimit: { nowSlot: 110, recentMoves: recent, windowSlots },
      }),
    ).toEqual({ ok: false, reason: "TooFast" });

    // Unencumbered at exact MAX_ROLLING_DIST_BASE_PX -> +1 px rejects
    const fullBaseRecent = buildMovesSummingTo(
      MAX_ROLLING_DIST_BASE_PX,
      Math.min(MAX_MOVES_PER_WINDOW - 2, Math.ceil(MAX_ROLLING_DIST_BASE_PX / MAX_STEP_BASE_PX)),
    );
    expect(
      validateMove({ x: 700, y: 640 }, { x: 701, y: 640 }, {
        carrying: false,
        rateLimit: { nowSlot: 110, recentMoves: fullBaseRecent, windowSlots },
      }),
    ).toEqual({ ok: false, reason: "TooFast" });
  });
});

describe("base geometry helpers", () => {
  it("classifies interior, doorway halves, and inward crossings consistently for all 6 bases", () => {
    for (const base of ARENA_CONTRACT.bases) {
      expect(isInsideBase(base.spawn, base)).toBe(true);
      expect(isInsideBase(base.kiosk, base)).toBe(true);

      const midX = Math.floor((base.door.line.x1 + base.door.line.x2) / 2);
      const lineY = base.door.line.y1;
      const outsideY = lineY - base.door.inwardNormal.y;

      expect(isInsideBase({ x: midX, y: outsideY }, base)).toBe(false);
      expect(isInsideBase({ x: midX, y: lineY }, base)).toBe(true);
      expect(
        crossedBaseLineInward({ x: midX, y: outsideY }, { x: midX, y: lineY }, base),
      ).toBe(true);
      expect(
        crossedBaseLineInward({ x: midX, y: lineY }, { x: midX, y: outsideY }, base),
      ).toBe(false);
    }
  });
});

describe("LocalMovementController speed, diagonal normalization, and wall/door sliding", () => {
  it("moves at BASE_SPEED_PX_PER_SEC unencumbered and CARRYING_SPEED_PX_PER_SEC carrying", () => {
    const baseCtrl = new LocalMovementController(600, 640);
    const carryCtrl = new LocalMovementController(600, 640);

    // 60 frames at 1000/60 ms = 1.0 second
    for (let i = 0; i < 60; i += 1) {
      baseCtrl.step({ x: 1, y: 0 }, 1000 / 60, { carrying: false });
      carryCtrl.step({ x: 1, y: 0 }, 1000 / 60, { carrying: true });
    }

    expect(baseCtrl.getPosition().x - 600).toBe(BASE_SPEED_PX_PER_SEC);
    expect(carryCtrl.getPosition().x - 600).toBe(CARRYING_SPEED_PX_PER_SEC);
  });

  it("normalizes diagonal input so speed matches BASE_SPEED_PX_PER_SEC", () => {
    const ctrl = new LocalMovementController(600, 600);
    for (let i = 0; i < 60; i += 1) {
      ctrl.step({ x: 1, y: 1 }, 1000 / 60, { carrying: false });
    }
    const pos = ctrl.getPosition();
    const dist = Math.hypot(pos.x - 600, pos.y - 600);
    expect(dist).toBeGreaterThanOrEqual(BASE_SPEED_PX_PER_SEC - 2);
    expect(dist).toBeLessThanOrEqual(BASE_SPEED_PX_PER_SEC + 2);
  });

  it("snaps flush to a wall and slides smoothly along it instead of sticking", () => {
    // Base 0 west wall starts at x = 256 (tiles x=8, y=3..8 -> px y=96..287)
    const ctrl = new LocalMovementController(253, 180);

    for (let i = 0; i < 30; i += 1) {
      const prev = ctrl.getPosition();
      const res = ctrl.step({ x: 1, y: 1 }, 1000 / 60);
      expect(Number.isInteger(res.state.x)).toBe(true);
      expect(Number.isInteger(res.state.y)).toBe(true);
      expect(isWallPx(res.state.x, res.state.y)).toBe(false);
      expect(validateMove(prev, { x: res.state.x, y: res.state.y }).ok).toBe(true);
    }

    const finalPos = ctrl.getPosition();
    // Should reach flush against x = 255 and slide noticeably downward in Y
    expect(finalPos.x).toBe(255);
    expect(finalPos.y).toBeGreaterThan(240);
  });

  it("stops flush at a locked rival door line and slides sideways without entering", () => {
    // Approach Base 1 (top-mid, door line y = 272, x = 928..991) diagonally up-right
    const ctrl = new LocalMovementController(940, 278);
    const ctx: MoveValidationContext = {
      playerBaseIndex: 0,
      bases: [{ baseIndex: 1, active: true, locked: true }],
    };

    let sawDoorLocked = false;
    for (let i = 0; i < 20; i += 1) {
      const prev = ctrl.getPosition();
      const res = ctrl.step({ x: 1, y: -1 }, 1000 / 60, ctx);
      if (res.blockedReason === "DoorLocked") {
        sawDoorLocked = true;
      }
      expect(validateMove(prev, { x: res.state.x, y: res.state.y }, ctx).ok).toBe(true);
      expect(res.state.y).toBeGreaterThanOrEqual(273);
    }

    expect(sawDoorLocked).toBe(true);
    expect(ctrl.getPosition().y).toBe(273);
    expect(ctrl.getPosition().x).toBeGreaterThan(955);
  });

  it("blocks all motion while stunned", () => {
    const ctrl = new LocalMovementController(960, 640);
    const res = ctrl.step({ x: 1, y: 0 }, 16.67, { stunned: true });
    expect(res.moved).toBe(false);
    expect(res.blockedReason).toBe("Stunned");
    expect(ctrl.getPosition()).toEqual({ x: 960, y: 640 });
  });

  it("slides along the valid axis at a door corner instead of cutting the wall or sticking", () => {
    const door = ARENA_CONTRACT.bases[0]!.door.pxRect;
    // Outer-left corner: (351, 288) -> 1 px diagonal candidate (352, 287) is rejected by crossesWall
    const startOuter = createLocalMovementState(door.x - 1, door.y + door.h);
    const singleStep = stepLocalMovement(startOuter, { x: 1, y: -1 }, 6);
    expect(singleStep.blockedReason).toBe("InWall");
    expect(singleStep.moved).toBe(true);
    expect({ x: singleStep.state.x, y: singleStep.state.y }).toEqual({
      x: door.x,
      y: door.y + door.h,
    });
    expect(
      validateMove(
        { x: startOuter.x, y: startOuter.y },
        { x: singleStep.state.x, y: singleStep.state.y },
      ).ok,
    ).toBe(true);

    // Multi-frame diagonal entry into Base 0 from outer-left corner
    const enterCtrl = new LocalMovementController(door.x - 1, door.y + door.h);
    for (let i = 0; i < 30; i += 1) {
      const prev = enterCtrl.getPosition();
      const res = enterCtrl.step({ x: 1, y: -1 }, 1000 / 60);
      expect(isWallPx(res.state.x, res.state.y)).toBe(false);
      expect(validateMove(prev, { x: res.state.x, y: res.state.y }).ok).toBe(true);
    }
    expect(enterCtrl.getPosition().x).toBeGreaterThanOrEqual(door.x);
    expect(enterCtrl.getPosition().y).toBeLessThan(door.y);

    // Exiting Base 0 diagonally from inner doorway pixel (352, 287) falls back to y-only first
    const startInner = createLocalMovementState(door.x, door.y + door.h - 1);
    const exitSingle = stepLocalMovement(startInner, { x: -1, y: 1 }, 6);
    expect(exitSingle.blockedReason).toBe("InWall");
    expect(exitSingle.moved).toBe(true);
    expect({ x: exitSingle.state.x, y: exitSingle.state.y }).toEqual({
      x: door.x,
      y: door.y + door.h,
    });
    expect(
      validateMove(
        { x: startInner.x, y: startInner.y },
        { x: exitSingle.state.x, y: exitSingle.state.y },
      ).ok,
    ).toBe(true);

    const exitCtrl = new LocalMovementController(door.x, door.y + door.h - 1);
    for (let i = 0; i < 30; i += 1) {
      const prev = exitCtrl.getPosition();
      const res = exitCtrl.step({ x: -1, y: 1 }, 1000 / 60);
      expect(isWallPx(res.state.x, res.state.y)).toBe(false);
      expect(validateMove(prev, { x: res.state.x, y: res.state.y }).ok).toBe(true);
    }
    expect(exitCtrl.getPosition().x).toBeLessThan(door.x);
    expect(exitCtrl.getPosition().y).toBeGreaterThan(door.y + door.h);
  });
});

describe("crossesWall and program-order parity", () => {
  it("matches program.rs movement_cannot_cut_through_a_wall_at_a_door_corner", () => {
    const door = ARENA_CONTRACT.bases[0]!.door.pxRect;
    const from: PointPx = { x: door.x - 1, y: door.y + door.h };
    const to: PointPx = { x: door.x, y: door.y + door.h - 1 };

    expect(isWallPx(from.x, from.y)).toBe(false);
    expect(isWallPx(to.x, to.y)).toBe(false);
    expect(validateMove(from, to)).toEqual({ ok: false, reason: "InWall" });

    // Program's two-step L-path around the corner succeeds
    expect(validateMove(from, { x: to.x, y: from.y })).toEqual({ ok: true });
    expect(validateMove({ x: to.x, y: from.y }, to)).toEqual({ ok: true });
  });

  it("allows diagonals crossing a corner between two free tiles", () => {
    // Between Base 0 door tiles (11,8) & (12,8) and plaza tiles (11,9) & (12,9)
    expect(validateMove({ x: 383, y: 287 }, { x: 384, y: 288 })).toEqual({ ok: true });
    // Open plaza tile boundary corner
    expect(validateMove({ x: 959, y: 639 }, { x: 960, y: 640 })).toEqual({ ok: true });
  });

  it("allows straight moves along wall edges", () => {
    // Horizontal along Base 0 south wall (y = 288 just below wall row ty = 8)
    expect(validateMove({ x: 330, y: 288 }, { x: 355, y: 288 })).toEqual({ ok: true });
    // Vertical along Base 0 left door jamb (x = 352 directly east of wall (10,8))
    expect(validateMove({ x: 352, y: 288 }, { x: 352, y: 260 })).toEqual({ ok: true });
    // Vertical along Base 0 right door jamb (x = 415 directly west of wall (13,8))
    expect(validateMove({ x: 415, y: 288 }, { x: 415, y: 260 })).toEqual({ ok: true });
  });

  it("enforces program check order: stunned -> dest wall -> max step -> crosses wall -> base lock -> rolling window", () => {
    // Too-long move into a wall reports InWall (destination wall checked before max step)
    expect(validateMove({ x: 960, y: 640 }, { x: 10, y: 10 })).toEqual({
      ok: false,
      reason: "InWall",
    });

    // Stunned takes precedence over destination in wall
    expect(
      validateMove({ x: 960, y: 640 }, { x: 10, y: 10 }, { stunned: true }),
    ).toEqual({ ok: false, reason: "Stunned" });

    // Max step takes precedence over crossesWall (and base lock)
    expect(
      validateMove(
        { x: 351, y: 288 },
        { x: 352, y: 255 }, // distSq = 1 + 33^2 = 1090 > 1024, dest in interior (free)
      ),
    ).toEqual({ ok: false, reason: "TooFast" });

    // crossesWall takes precedence over DoorLocked
    expect(
      validateMove(
        { x: 351, y: 288 },
        { x: 352, y: 272 }, // crosses jamb (10,8) and crosses Base 0 door line y=272
        {
          playerBaseIndex: 1,
          bases: [{ baseIndex: 0, active: true, locked: true }],
        },
      ),
    ).toEqual({ ok: false, reason: "InWall" });

    // DoorLocked takes precedence over rolling window rate limit
    const windowSlots = getMoveWindowSlots(DEVNET_ER_SLOT_TIME_MS);
    const fullWindow = buildMovesSummingTo(MAX_ROLLING_DIST_BASE_PX, MAX_MOVES_PER_WINDOW, 1000);
    expect(
      validateMove(
        { x: 960, y: 273 },
        { x: 960, y: 272 },
        {
          playerBaseIndex: 0,
          bases: [{ baseIndex: 1, active: true, locked: true }],
          rateLimit: { nowSlot: 1050, recentMoves: fullWindow, windowSlots },
        },
      ),
    ).toEqual({ ok: false, reason: "DoorLocked" });
  });

  it("matches Rust midpoint branch when distSq > tileSize^2", () => {
    // (351, 255) -> (351, 289): distSq = 34^2 = 1156 > 1024, midpoint = (351, 272) in wall (10,8)
    expect(crossesWall({ x: 351, y: 255 }, { x: 351, y: 289 }, 34 * 34)).toBe(true);
    // (352, 255) -> (352, 289): distSq = 34^2 = 1156 > 1024, midpoint = (352, 272) in door (11,8)
    expect(crossesWall({ x: 352, y: 255 }, { x: 352, y: 289 }, 34 * 34)).toBe(false);
    // Odd sum rounds down like Rust u16::midpoint: floor((351 + 352) / 2) = 351 (wall)
    expect(crossesWall({ x: 351, y: 255 }, { x: 352, y: 289 }, 1 + 34 * 34)).toBe(true);
    // floor((352 + 353) / 2) = 352 (door)
    expect(crossesWall({ x: 352, y: 255 }, { x: 353, y: 289 }, 1 + 34 * 34)).toBe(false);
  });

  // Hand-computed segments around Base 0 door:
  // door tiles (11,8) & (12,8) => px x=352..415, y=256..287
  // left jamb wall (10,8) => x=320..351, y=256..287
  // right jamb wall (13,8) => x=416..447, y=256..287
  // interior row ty=7 (y=224..255) and plaza row ty=9 (y=288..319) are free across tx=10..13.
  const DOOR_CORNER_CASES: readonly ValidateMoveCase[] = [
    {
      name: "outer-left 1px diagonal: yCross=0 < xCross=1 -> checks wall (10,8) -> InWall",
      from: { x: 351, y: 288 },
      to: { x: 352, y: 287 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "outer-left wide diagonal: xCross=3 < yCross=6 -> checks free (11,9) -> ok",
      from: { x: 351, y: 290 },
      to: { x: 354, y: 287 },
      expected: { ok: true },
    },
    {
      name: "outer-left exact corner tie: xCross=2 == yCross=2 -> checks (11,9) & wall (10,8) -> InWall",
      from: { x: 351, y: 289 },
      to: { x: 353, y: 287 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "outer-left steep diagonal: yCross=4 < xCross=9 -> checks wall (10,8) -> InWall",
      from: { x: 349, y: 289 },
      to: { x: 353, y: 286 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "outer-left exit from jamb edge: xCross=0 < yCross=1 -> checks wall (10,8) -> InWall",
      from: { x: 352, y: 287 },
      to: { x: 351, y: 289 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "outer-left exit clearing jamb: yCross=3 < xCross=4 -> checks free (11,9) -> ok",
      from: { x: 354, y: 287 },
      to: { x: 351, y: 289 },
      expected: { ok: true },
    },
    {
      name: "outer-right exact 0==0 corner tie: checks (12,9) & wall (13,8) -> InWall",
      from: { x: 416, y: 288 },
      to: { x: 415, y: 287 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "outer-right wide diagonal: xCross=3 < yCross=6 -> checks free (12,9) -> ok",
      from: { x: 417, y: 290 },
      to: { x: 414, y: 287 },
      expected: { ok: true },
    },
    {
      name: "inner-left corner tie entering door: xCross=2 == yCross=2 -> checks (11,7) & wall (10,8) -> InWall",
      from: { x: 351, y: 255 },
      to: { x: 353, y: 257 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "inner-left shallow diagonal entering door: xCross=2 < yCross=3 -> checks free (11,7) -> ok",
      from: { x: 351, y: 255 },
      to: { x: 354, y: 257 },
      expected: { ok: true },
    },
    {
      name: "inner-right corner tie exiting door into base: xCross=2 == yCross=2 -> checks wall (13,8) -> InWall",
      from: { x: 415, y: 257 },
      to: { x: 417, y: 255 },
      expected: { ok: false, reason: "InWall" },
    },
    {
      name: "inner-right diagonal clearing jamb into base: yCross=3 < xCross=4 -> checks free (12,7) -> ok",
      from: { x: 414, y: 257 },
      to: { x: 417, y: 255 },
      expected: { ok: true },
    },
  ];

  it.each(DOOR_CORNER_CASES)("$name", ({ from, to, ctx, expected }) => {
    expect(validateMove(from, to, ctx)).toEqual(expected);
  });
});
