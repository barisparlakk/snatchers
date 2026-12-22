import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildArenaFromTiled, serializeArena } from "./export-arena.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../..");

const TMJ_PATH = path.join(REPO_ROOT, "assets/maps/arena.tmj");
const ARENA_JSON_PATH = path.join(__dirname, "arena.json");

function isWall(bytes: readonly number[], widthTiles: number, tx: number, ty: number): boolean {
  const idx = ty * widthTiles + tx;
  return ((bytes[idx >> 3] >> (idx & 7)) & 1) === 1;
}

describe("arena map export contract", () => {
  const tmj = JSON.parse(fs.readFileSync(TMJ_PATH, "utf8"));
  const arena = JSON.parse(fs.readFileSync(ARENA_JSON_PATH, "utf8"));

  it("matches a fresh export from assets/maps/arena.tmj byte-for-byte and is deterministic", () => {
    const first = serializeArena(buildArenaFromTiled(tmj));
    const second = serializeArena(buildArenaFromTiled(tmj));
    const onDisk = fs.readFileSync(ARENA_JSON_PATH, "utf8");

    expect(first).toBe(second);
    expect(onDisk).toBe(first);
  });

  it("satisfies GAME_DESIGN §3 world and bitmap dimensions", () => {
    expect(arena.tileSize).toBe(32);
    expect(arena.widthTiles).toBe(60);
    expect(arena.heightTiles).toBe(40);
    expect(arena.widthPx).toBe(1920);
    expect(arena.heightPx).toBe(1280);
    expect(arena.origin).toBe("top-left");

    expect(arena.wallBitmap.encoding).toBe("packed-lsb-first");
    expect(arena.wallBitmap.order).toBe("row-major");
    expect(arena.wallBitmap.bitCount).toBe(2400);
    expect(arena.wallBitmap.byteCount).toBe(300);
    expect(arena.wallBitmap.bytes).toHaveLength(300);
  });

  it("defines 6 symmetric bases (3 top, 3 bottom), 8x6 with 2-tile plaza doors and 6 pedestals each", () => {
    expect(arena.bases).toHaveLength(6);
    const topBases = arena.bases.filter((b: { side: string }) => b.side === "top");
    const bottomBases = arena.bases.filter((b: { side: string }) => b.side === "bottom");
    expect(topBases).toHaveLength(3);
    expect(bottomBases).toHaveLength(3);

    for (let i = 0; i < 6; i++) {
      const base = arena.bases[i];
      expect(base.index).toBe(i);
      expect(base.tileRect.w).toBe(8);
      expect(base.tileRect.h).toBe(6);
      expect(base.interiorTileRect).toEqual({
        x: base.tileRect.x + 1,
        y: base.tileRect.y + 1,
        w: 6,
        h: 4,
      });

      expect(base.door.tiles).toHaveLength(2);
      expect(base.door.tileRect.w).toBe(2);
      expect(base.door.tileRect.h).toBe(1);
      expect(base.door.line.y1).toBe(base.door.line.y2);
      expect(base.door.line.x2 - base.door.line.x1).toBe(64);
      expect(base.door.inwardNormal.y).toBe(base.side === "top" ? -1 : 1);

      for (const dt of base.door.tiles) {
        expect(isWall(arena.wallBitmap.bytes, arena.widthTiles, dt.x, dt.y)).toBe(false);
      }

      expect(base.pedestals).toHaveLength(6);
      for (const ped of base.pedestals) {
        expect(isWall(arena.wallBitmap.bytes, arena.widthTiles, ped.tile.x, ped.tile.y)).toBe(
          false,
        );
        expect(ped.px.x).toBe(ped.tile.x * 32 + 16);
        expect(ped.px.y).toBe(ped.tile.y * 32 + 16);
      }
    }

    // Base columns sit at tiles 5, 26 and 47: a 13-tile gap between neighbours, mirrored left to right
    expect(arena.bases.map((b: { tileRect: { x: number } }) => b.tileRect.x)).toEqual([
      5, 26, 47, 5, 26, 47,
    ]);

    // Top and bottom base columns share identical x alignment
    for (let col = 0; col < 3; col++) {
      expect(arena.bases[col].tileRect.x).toBe(arena.bases[col + 3].tileRect.x);
      expect(arena.bases[col].tileRect.y + arena.bases[col + 3].tileRect.y + 6).toBe(40);
    }
  });

  it("places a walkable center-out conveyor belt centered vertically in the plaza", () => {
    expect(arena.belt.direction).toBe("center-out");
    expect(arena.belt.spawnPx).toEqual({ x: 960, y: 640 });
    expect(arena.belt.spawnPx.x - arena.belt.startPx.x).toBe(arena.belt.lengthPx / 2);
    expect(arena.belt.startPx.y).toBe(640);
    expect(arena.belt.endPx.y).toBe(640);
    expect(arena.belt.endPx.x).toBeGreaterThan(arena.belt.startPx.x);
    expect(arena.belt.lengthPx).toBe(arena.belt.endPx.x - arena.belt.startPx.x);

    const { x, y, w, h } = arena.belt.tileRect;
    for (let ty = y; ty < y + h; ty++) {
      for (let tx = x; tx < x + w; tx++) {
        expect(isWall(arena.wallBitmap.bytes, arena.widthTiles, tx, ty)).toBe(false);
      }
    }
  });

  it("rejects invalid maps where a door tile is marked solid in collision", () => {
    const mutated = structuredClone(tmj);
    const collisionLayer = mutated.layers.find((l: { name: string }) => l.name === "collision");
    const wallsLayer = mutated.layers.find((l: { name: string }) => l.name === "walls");
    const doorIdx = 8 * 60 + 8; // base 0 left door tile
    collisionLayer.data[doorIdx] = 367;
    wallsLayer.data[doorIdx] = 282;

    expect(() => buildArenaFromTiled(mutated)).toThrow(/must be walkable/);
  });
});
