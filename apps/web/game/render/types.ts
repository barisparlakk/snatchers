export type {
  ArenaBase,
  ArenaBelt,
  ArenaContract,
  ArenaDoor,
  ArenaLine,
  ArenaPedestal,
  ArenaPx,
  ArenaRect,
  ArenaTile,
  ArenaWallBitmap,
} from "shared";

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
