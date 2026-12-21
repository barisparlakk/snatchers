import {
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_RIDE_DURATION_MS,
  CONVEYOR_SPAWN_INTERVAL_MS,
  SPECIES_COUNT,
  TILE_SIZE_PX,
  calcCreaturePrice,
  type RarityId,
  type SpeciesId,
} from "shared";
import { ARENA_CONTRACT } from "../render/arenaData";
import { TAG_SPEC } from "../render/palette";
import type { ArenaBelt, ArenaContract, ArenaPx, ArenaRect } from "../render/types";

export const WORLD_PX_PER_UNIT = TILE_SIZE_PX;

export interface SceneVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface SceneRect {
  readonly x: number;
  readonly z: number;
  readonly w: number;
  readonly d: number;
  readonly cx: number;
  readonly cz: number;
}

export interface WallTileInstance {
  readonly tx: number;
  readonly ty: number;
  /** Center X in scene units (`tx + 0.5`). */
  readonly x: number;
  /** Center Z in scene units (`ty + 0.5`). */
  readonly z: number;
}

export interface BeltPosition {
  readonly x: number;
  readonly y: number;
  /** Normalized `[0, 1]` ride progress along `startPx -> endPx`. */
  readonly progress: number;
  /** True while the item is actively riding on the belt (`0 <= progress < 1`). */
  readonly active: boolean;
}

export interface ScheduledBeltItem {
  readonly id: string;
  readonly spawnIndex: number;
  readonly spawnTimeMs: number;
  readonly speciesId: SpeciesId;
  readonly rarityId: RarityId;
  readonly price: number;
  readonly position: BeltPosition;
}

export interface BarcodeBar {
  /** Normalized horizontal start in `[0, 100]`. */
  readonly x: number;
  /** Normalized bar width in `(0, 100]`. */
  readonly width: number;
}

export interface BarcodeSpec {
  readonly id: string;
  readonly hash: number;
  readonly bits: readonly number[];
  readonly bars: readonly BarcodeBar[];
  readonly tiltDeg: number;
}

/**
 * Maps 2D world pixel coordinates (+x right, +y down) into Three.js scene units
 * (1 tile = 1 unit, world y -> scene z, scene height -> y).
 */
export function worldPxToScene(
  px: ArenaPx,
  heightY = 0,
  tileSize: number = WORLD_PX_PER_UNIT,
): SceneVec3 {
  return {
    x: px.x / tileSize,
    y: heightY,
    z: px.y / tileSize,
  };
}

/**
 * Inverse mapping from scene X/Z coordinates back to world pixels.
 */
export function sceneToWorldPx(
  x: number,
  z: number,
  tileSize: number = WORLD_PX_PER_UNIT,
): ArenaPx {
  return {
    x: x * tileSize,
    y: z * tileSize,
  };
}

/**
 * Maps a 2D world pixel rectangle into scene dimensions and center coordinates.
 */
export function worldRectToScene(
  rect: ArenaRect,
  tileSize: number = WORLD_PX_PER_UNIT,
): SceneRect {
  const x = rect.x / tileSize;
  const z = rect.y / tileSize;
  const w = rect.w / tileSize;
  const d = rect.h / tileSize;
  return {
    x,
    z,
    w,
    d,
    cx: x + w / 2,
    cz: z + d / 2,
  };
}

/**
 * Counts the exact number of set bits in `arena.wallBitmap.bytes` (LSB-first row-major).
 */
export function countSetWallBits(arena: ArenaContract = ARENA_CONTRACT): number {
  const { bytes, bitCount } = arena.wallBitmap;
  let count = 0;
  for (let idx = 0; idx < bitCount; idx += 1) {
    if (((bytes[idx >> 3] >> (idx & 7)) & 1) === 1) {
      count += 1;
    }
  }
  return count;
}

/**
 * Unpacks the contract's LSB-first row-major wall bitmap into 3D wall tile instances.
 * Each set bit `(tx, ty)` produces one instance centered at `(tx + 0.5, ty + 0.5)`.
 */
export function extractWallInstances(
  arena: ArenaContract = ARENA_CONTRACT,
): WallTileInstance[] {
  const { widthTiles, heightTiles, wallBitmap } = arena;
  const { bytes } = wallBitmap;
  const instances: WallTileInstance[] = [];

  for (let ty = 0; ty < heightTiles; ty += 1) {
    const rowOffset = ty * widthTiles;
    for (let tx = 0; tx < widthTiles; tx += 1) {
      const idx = rowOffset + tx;
      if (((bytes[idx >> 3] >> (idx & 7)) & 1) === 1) {
        instances.push({
          tx,
          ty,
          x: tx + 0.5,
          z: ty + 0.5,
        });
      }
    }
  }

  return instances;
}

/**
 * Computes a conveyor item's 2D world pixel position at `nowMs`, given when it spawned.
 */
export function computeBeltPositionAtTime(
  belt: ArenaBelt,
  spawnTimeMs: number,
  nowMs: number,
  rideDurationMs: number = CONVEYOR_RIDE_DURATION_MS,
): BeltPosition {
  if (rideDurationMs <= 0) {
    return {
      x: belt.endPx.x,
      y: belt.endPx.y,
      progress: 1,
      active: false,
    };
  }

  const rawProgress = (nowMs - spawnTimeMs) / rideDurationMs;
  const active = rawProgress >= 0 && rawProgress < 1;
  const clamped = Math.min(1, Math.max(0, rawProgress));

  return {
    x: belt.startPx.x + (belt.endPx.x - belt.startPx.x) * clamped,
    y: belt.startPx.y + (belt.endPx.y - belt.startPx.y) * clamped,
    progress: rawProgress,
    active,
  };
}

const BELT_SPECIES_ROTATION: readonly SpeciesId[] = [0, 4, 8, 11, 2, 6, 10, 1, 5, 9, 3, 7];

function resolveBeltSpecies(spawnIndex: number): SpeciesId {
  const len = BELT_SPECIES_ROTATION.length;
  const idx = ((spawnIndex % len) + len) % len;
  return (BELT_SPECIES_ROTATION[idx] % SPECIES_COUNT) as SpeciesId;
}

function resolveBeltRarity(spawnIndex: number): RarityId {
  // Every 5th spawn (including spawnIndex = -2 at t = 0) is Legendary so the belt always
  // showcases one gold-beamed legendary specimen alongside common/rare/epic freight.
  const mod = ((spawnIndex % 5) + 5) % 5;
  if (mod === 3) return 3; // legendary
  if (mod === 1) return 2; // epic
  if (mod === 4) return 1; // rare
  return 0; // common
}

/**
 * Computes the deterministic set of active creatures currently riding the belt at `nowMs`.
 * Pre-seeds negative spawn indices so the belt starts full at `t = 0`, spawns a new item
 * every `spawnIntervalMs`, rides over `rideDurationMs`, and never exceeds `maxVisibleItems`.
 */
export function computeBeltScheduleAtTime(
  belt: ArenaBelt,
  nowMs: number,
  spawnIntervalMs: number = CONVEYOR_SPAWN_INTERVAL_MS,
  rideDurationMs: number = CONVEYOR_RIDE_DURATION_MS,
  maxVisibleItems: number = CONVEYOR_MAX_VISIBLE_ITEMS,
): ScheduledBeltItem[] {
  if (spawnIntervalMs <= 0 || rideDurationMs <= 0 || maxVisibleItems <= 0) {
    return [];
  }

  const latestSpawnIdx = Math.floor(nowMs / spawnIntervalMs);
  const earliestSpawnIdx = Math.floor((nowMs - rideDurationMs) / spawnIntervalMs) + 1;
  const items: ScheduledBeltItem[] = [];

  for (let k = latestSpawnIdx; k >= earliestSpawnIdx && items.length < maxVisibleItems; k -= 1) {
    const spawnTimeMs = k * spawnIntervalMs;
    const position = computeBeltPositionAtTime(belt, spawnTimeMs, nowMs, rideDurationMs);
    if (!position.active) continue;

    const speciesId = resolveBeltSpecies(k);
    const rarityId = resolveBeltRarity(k);
    items.push({
      id: `belt-${k}-${speciesId}-${rarityId}`,
      spawnIndex: k,
      spawnTimeMs,
      speciesId,
      rarityId,
      price: calcCreaturePrice(speciesId, rarityId),
      position,
    });
  }

  // Return oldest-first (rightmost on belt -> leftmost) for stable DOM order
  items.reverse();
  return items;
}

/**
 * Deterministic 32-bit FNV-1a string hash.
 */
export function hashStringFnv1a(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Computes a deterministic subtle hang tilt within `[-maxTiltDeg, +maxTiltDeg]` for a tag id.
 */
export function deterministicTagTiltDeg(
  id: string,
  maxTiltDeg: number = TAG_SPEC.maxTiltDeg,
): number {
  const hash = hashStringFnv1a(`${id}#tilt`);
  const norm = (hash & 0xffff) / 0xffff; // [0, 1]
  const deg = (norm * 2 - 1) * maxTiltDeg;
  return Math.round(deg * 10) / 10;
}

/**
 * Generates a deterministic shipping-tag barcode pattern and tilt from a creature id.
 * Always starts and ends with crisp guard bars like a real parcel label.
 */
export function generateBarcodeFromId(
  id: string,
  barCount = 20,
): BarcodeSpec {
  const safeCount = Math.max(8, Math.trunc(barCount));
  const hash = hashStringFnv1a(id);
  let state = hash || 0x9e3779b9;

  const bits: number[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    if (i === 0 || i === safeCount - 1) {
      bits.push(1);
      continue;
    }
    if (i === 1 || i === safeCount - 2) {
      bits.push(0);
      continue;
    }
    // xorshift32 step
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    bits.push((state & 1) === 1 ? 1 : 0);
  }

  // Ensure interior is never all-zeros so every tag has readable bars
  if (!bits.slice(2, -2).includes(1)) {
    bits[Math.floor(safeCount / 2)] = 1;
  }

  const slotWidth = 100 / safeCount;
  const bars: BarcodeBar[] = [];
  let i = 0;
  while (i < safeCount) {
    if (bits[i] === 0) {
      i += 1;
      continue;
    }
    let run = 1;
    while (i + run < safeCount && bits[i + run] === 1 && run < 2) {
      run += 1;
    }
    const width = Math.max(slotWidth * 0.65, run * slotWidth * 0.88);
    bars.push({
      x: Number((i * slotWidth).toFixed(2)),
      width: Number(width.toFixed(2)),
    });
    i += run;
  }

  return {
    id,
    hash,
    bits,
    bars,
    tiltDeg: deterministicTagTiltDeg(id),
  };
}

/**
 * Computes the camera arm distance for the fixed ~55 deg diorama view so narrow portrait
 * viewports (e.g. 375x667) automatically zoom out enough to keep movement and surrounding
 * landmarks comfortably framed.
 */
export function computeCameraDistance(aspect: number, baseDistance = 24.5): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 10;
  if (safeAspect >= 1.15) {
    return baseDistance;
  }
  const factor = Math.min(1.85, Math.pow(1.15 / Math.max(0.42, safeAspect), 0.72));
  return Number((baseDistance * factor).toFixed(2));
}
