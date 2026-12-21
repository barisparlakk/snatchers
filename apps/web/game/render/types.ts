export interface ArenaTile {
  readonly x: number;
  readonly y: number;
}

export interface ArenaPx {
  readonly x: number;
  readonly y: number;
}

export interface ArenaRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ArenaLine {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface ArenaPedestal {
  readonly index: number;
  readonly tile: ArenaTile;
  readonly px: ArenaPx;
}

export interface ArenaDoor {
  readonly facing: "south" | "north";
  readonly inwardNormal: ArenaPx;
  readonly tiles: readonly ArenaTile[];
  readonly tileRect: ArenaRect;
  readonly pxRect: ArenaRect;
  readonly line: ArenaLine;
}

export interface ArenaBase {
  readonly index: number;
  readonly side: "top" | "bottom";
  readonly tileRect: ArenaRect;
  readonly pxRect: ArenaRect;
  readonly interiorTileRect: ArenaRect;
  readonly interiorPxRect: ArenaRect;
  readonly spawn: ArenaPx;
  readonly kiosk: ArenaPx;
  readonly door: ArenaDoor;
  readonly pedestals: readonly ArenaPedestal[];
}

export interface ArenaBelt {
  readonly direction: "left-to-right";
  readonly tileRect: ArenaRect;
  readonly pxRect: ArenaRect;
  readonly startPx: ArenaPx;
  readonly endPx: ArenaPx;
  readonly lengthPx: number;
  readonly waypointsPx: readonly ArenaPx[];
}

export interface ArenaWallBitmap {
  readonly encoding: string;
  readonly order: string;
  readonly bitCount: number;
  readonly byteCount: number;
  readonly bytes: readonly number[];
}

export interface ArenaContract {
  readonly version: number;
  readonly sourceMap: string;
  readonly origin: string;
  readonly tileSize: number;
  readonly widthTiles: number;
  readonly heightTiles: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly wallBitmap: ArenaWallBitmap;
  readonly plaza: {
    readonly tileRect: ArenaRect;
    readonly pxRect: ArenaRect;
  };
  readonly bases: readonly ArenaBase[];
  readonly belt: ArenaBelt;
}

/**
 * Plain data interface representing a player to render.
 * Designed so B-07 netcode can feed decoded PlayerState accounts directly.
 */
export interface PlayerRenderState {
  readonly id: string;
  readonly name: string;
  readonly baseIndex: number;
  readonly x: number;
  readonly y: number;
  readonly isLocal?: boolean;
  readonly carrying?: boolean;
  readonly stunned?: boolean;
  readonly facingX?: number;
  readonly facingY?: number;
}

/**
 * Optional per-base visual state fed by room/base accounts when available.
 */
export interface BaseRenderState {
  readonly baseIndex: number;
  readonly active: boolean;
  readonly lockRemainingMs?: number;
  readonly lockDurationMs?: number;
  readonly occupiedPedestals?: readonly number[];
  readonly insuredPedestals?: readonly number[];
}

export const RENDER_DEPTH = {
  GROUND: 0,
  BELT_TILE: 1,
  BELT_ANIM: 2,
  BASE_OVERLAY: 3,
  PROPS_TILE: 4,
  PEDESTALS: 5,
  WALLS_TILE: 6,
  DOOR_LOCK: 8,
  PLAYERS_BASE: 100,
  HUD: 10000,
} as const;
