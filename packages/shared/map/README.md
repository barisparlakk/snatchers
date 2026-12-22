# Snatchers Arena Map Contract

Source of truth: [`assets/maps/arena.tmj`](../../../assets/maps/arena.tmj) (Tiled 1.11 / JSON 1.10 orthogonal map, embedded tileset `assets/maps/kenney_topdown_32.png`).
Exported contract: [`packages/shared/map/arena.json`](./arena.json) — consumed by Rust codegen (`S-03`), the Phaser client (`B-05`, `B-06`, `B-09`, `B-12`), and the bot runner (`B-15`).

## Export Command

Requires plain Node 24+ (no external npm dependencies):

```bash
# Export assets/maps/arena.tmj -> packages/shared/map/arena.json
node packages/shared/map/export-arena.mjs

# Verify arena.json is up to date without writing (exits non-zero if stale)
node packages/shared/map/export-arena.mjs --check
```

The exporter validates all `docs/GAME_DESIGN.md` §3 geometry invariants, checks 1:1 agreement between the `walls` and `collision` tile layers, and runs a BFS flood-fill from the plaza to verify that every base door, spawn point, and pedestal is reachable. Output is deterministic and byte-identical across runs.

## Coordinate System & Units

- **Origin**: top-left `(0, 0)`, `+x` right (East), `+y` down (South).
- **World**: `60 × 40` tiles at `32 × 32 px` = `1920 × 1280 px` (all pixel coordinates fit in `u16`).
- **Tile coordinates (`tile`, `tileRect`)**: 0-based grid cell indices (`tx ∈ [0, 59]`, `ty ∈ [0, 39]`).
  - Tile `(tx, ty)` covers pixel rectangle `[tx * 32, (tx + 1) * 32) × [ty * 32, (ty + 1) * 32)`.
  - Tile center in pixels is `(tx * 32 + 16, ty * 32 + 16)`.
  - Pixel to tile: `tx = floor(px / 32)`, `ty = floor(py / 32)`.
- **Pixel coordinates (`px`, `pxRect`, `line`, `spawn`, `kiosk`, `startPx`, `endPx`, `waypointsPx`)**: 0-based world pixels.
- **Rectangles**: `{ x, y, w, h }` where `(x, y)` is the top-left corner and `w`, `h` are width and height.

## `arena.json` Schema

| Field | Type | Description |
|---|---|---|
| `version` | `1` | Contract schema version. |
| `sourceMap` | `string` | Repo-relative POSIX path to the source Tiled map (`"assets/maps/arena.tmj"`). |
| `origin` | `"top-left"` | Coordinate origin convention. |
| `units` | `{ tile, px }` | Human-readable unit descriptions. |
| `tileSize` | `number` (`32`) | Tile edge length in pixels. |
| `widthTiles`, `heightTiles` | `number` (`60`, `40`) | Map dimensions in tiles. |
| `widthPx`, `heightPx` | `number` (`1920`, `1280`) | Map dimensions in pixels. |
| `wallBitmap` | `object` | Packed static wall collision bitmap (see below). |
| `plaza` | `{ tileRect, pxRect }` | Central open plaza bounds (`x=6..53, y=9..30`, `48×22` tiles). |
| `bases` | `Base[6]` | Six base slots ordered by `index` `0..5` (0–2 top left→right, 3–5 bottom left→right). |
| `belt` | `object` | Conveyor belt bounds, path and center spawn point. |

### `wallBitmap` Encoding

- `encoding`: `"packed-lsb-first"`
- `order`: `"row-major"`
- `bitCount`: `2400` (`60 * 40`)
- `byteCount`: `300` (`2400 / 8`, exact multiple of 8 with no padding bits)
- `bytes`: `number[300]` (unsigned bytes `0..255`)

Bit `1` = solid static wall (outer arena perimeter and base walls).
Bit `0` = statically walkable (plaza, walkways, conveyor belt, base doors, base interiors, pedestals, spawns, kiosks). Locked rival doors and inactive bases are enforced dynamically using `bases[i].door` and `bases[i].interiorPxRect`.

**Lookup in TypeScript:**
```ts
export function isWallTile(bytes: readonly number[], widthTiles: number, heightTiles: number, tx: number, ty: number): boolean {
  if (tx < 0 || ty < 0 || tx >= widthTiles || ty >= heightTiles) return true;
  const idx = ty * widthTiles + tx;
  return ((bytes[idx >> 3] >> (idx & 7)) & 1) === 1;
}
```

**Lookup in Rust (`constants.rs`):**
```rust
pub fn is_wall_tile(tx: u16, ty: u16) -> bool {
    if tx >= ARENA_WIDTH_TILES || ty >= ARENA_HEIGHT_TILES {
        return true;
    }
    let idx = (ty as usize) * (ARENA_WIDTH_TILES as usize) + (tx as usize);
    ((WALL_BITMAP[idx >> 3] >> (idx & 7)) & 1) == 1
}
```

### `bases[i]` Shape

| Field | Units | Description |
|---|---|---|
| `index` | `0..5` | Base slot ID (matches onchain `Base.base_idx` / `PlayerState.base_idx`). |
| `side` | `"top" \| "bottom"` | Row placement around the plaza (`0, 1, 2` top; `3, 4, 5` bottom). |
| `tileRect`, `pxRect` | tiles / px | Outer `8×6` tile (`256×192` px) footprint including 1-tile walls. |
| `interiorTileRect`, `interiorPxRect` | tiles / px | Walkable `6×4` tile (`192×128` px) interior inside the walls. |
| `spawn` | px `{ x, y }` | Default player spawn point (center of the base interior). |
| `kiosk` | px `{ x, y }` | Bank kiosk interaction point at the back-center of the base interior. |
| `door.facing` | `"south" \| "north"` | Direction facing the plaza (`"south"` for top bases, `"north"` for bottom bases). |
| `door.inwardNormal` | unit vec `{ x, y }` | `{ x: 0, y: -1 }` for top bases; `{ x: 0, y: 1 }` for bottom bases. |
| `door.tiles` | `Tile[2]` | The two walkable doorway tiles. |
| `door.tileRect`, `door.pxRect` | tiles / px | `2×1` tile (`64×32` px) doorway rectangle. |
| `door.line` | px `{ x1, y1, x2, y2 }` | Horizontal base line along the vertical center of the doorway tiles (`y1 === y2`). |
| `pedestals` | `Pedestal[6]` | Six pedestals (`index: 0..5`), each with `tile: { x, y }` and `px: { x, y }` (exact tile center). |

**Base line crossing rule**:
- For top bases (`inwardNormal.y === -1`, `door.line.y1 = 272`): crossing from `y > 272` to `y <= 272` within `x ∈ [door.line.x1, door.line.x2]` is **inward** (triggers deposit for the owner; blocked when locked for rivals).
- For bottom bases (`inwardNormal.y === 1`, `door.line.y1 = 1008`): crossing from `y < 1008` to `y >= 1008` within `x ∈ [door.line.x1, door.line.x2]` is **inward**.

### `belt` Shape

| Field | Units | Description |
|---|---|---|
| `direction` | `"center-out"` | Creatures spawn at `spawnPx` and ride toward alternating ends: even spawns right, odd spawns left. |
| `tileRect`, `pxRect` | tiles / px | Visual belt track (`x=12..47, y=19..20`, `36×2` tiles = `1152×64` px). |
| `startPx`, `endPx` | px `{ x, y }` | Left end `(400, 640)` and right end `(1520, 640)`. Creatures fall off at either end. |
| `spawnPx` | px `{ x, y }` | Spawn point `(960, 640)`, the midpoint of the path. |
| `lengthPx` | px (`1120`) | Full length of the path (`endPx.x - startPx.x`). A new creature rides half of it. |
| `waypointsPx` | `Px[]` | Ordered polyline waypoints `[{ x: 400, y: 640 }, { x: 1520, y: 640 }]`. |

The belt moves at `lengthPx / rideDurationMs`. A creature placed at offset `o` px from `startPx.x` is at `startPx.x + o + speed * elapsed` when moving right and `startPx.x + o - speed * elapsed` when moving left, and falls off when it passes either end. New spawns use `o = lengthPx / 2`, so they ride for `rideDurationMs / 2`.

## Layout Summary

| Base | Side | Outer tiles (`x, y, w, h`) | Interior tiles | Door tiles | Door line (`px`) |
|---|---|---|---|---|---|
| 0 | top | `5, 3, 8, 6` | `6, 4, 6, 4` | `(8,8), (9,8)` | `x: 256..320, y: 272` |
| 1 | top | `26, 3, 8, 6` | `27, 4, 6, 4` | `(29,8), (30,8)` | `x: 928..992, y: 272` |
| 2 | top | `47, 3, 8, 6` | `48, 4, 6, 4` | `(50,8), (51,8)` | `x: 1600..1664, y: 272` |
| 3 | bottom | `5, 31, 8, 6` | `6, 32, 6, 4` | `(8,31), (9,31)` | `x: 256..320, y: 1008` |
| 4 | bottom | `26, 31, 8, 6` | `27, 32, 6, 4` | `(29,31), (30,31)` | `x: 928..992, y: 1008` |
| 5 | bottom | `47, 31, 8, 6` | `48, 32, 6, 4` | `(50,31), (51,31)` | `x: 1600..1664, y: 1008` |

Neighbouring bases on one side are 13 tiles apart, and the corner bases have 4 free tiles to the
perimeter wall. The outer column of each corner base lies one tile outside the plaza.

The program has this map compiled in, so after a map change the program upgrade and the web and bot
deploys have to go out together, with no round running. With two different maps, the program refuses
moves that look fine in the browser.

Pedestal offsets relative to each base's top-left tile `(bx, by)`:
- Top bases: `0:(2,1), 1:(5,1), 2:(1,2), 3:(6,2), 4:(1,4), 5:(6,4)`
- Bottom bases (vertically mirrored): `0:(2,4), 1:(5,4), 2:(1,3), 3:(6,3), 4:(1,1), 5:(6,1)`
