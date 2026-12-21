import type { ArenaContract } from "../arena/types.js";

/**
 * Integer pixel coordinate in the arena (`0 <= x < widthPx`, `0 <= y < heightPx`).
 * Matches the onchain `PlayerState` `x: u16, y: u16` representation.
 */
export interface PointPx {
  readonly x: number;
  readonly y: number;
}

/**
 * Move rejection reasons mirroring the Snatchers Anchor program error enum
 * (docs/ARCHITECTURE.md §4).
 */
export type MoveRejectReason = "Stunned" | "TooFast" | "InWall" | "DoorLocked";

export type MoveValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: MoveRejectReason };

/**
 * Dynamic access state for a base slot (0..5).
 * Bases omitted from `MoveValidationContext.bases` default to `{ active: true, locked: false }`.
 */
export interface BaseAccessState {
  readonly baseIndex: number;
  /** False for empty seats in rooms with fewer than 6 players (not enterable). Defaults to true. */
  readonly active?: boolean;
  /** Explicit lock flag (e.g. client UI or local mock state). */
  readonly locked?: boolean;
  /** Onchain lock expiry slot (`Base.lock_until_slot`). Locked while `nowSlot < lockUntilSlot`. */
  readonly lockUntilSlot?: number;
}

/**
 * Single accepted move entry in the S-SP1 rolling 1.0 s movement window.
 */
export interface MoveWindowEntry {
  readonly slot: number;
  /** Integer Euclidean step distance `isqrt(dx^2 + dy^2)`. */
  readonly distPx: number;
}

/**
 * Optional S-SP1 §5.3 rolling rate-limit and distance-budget state.
 * Pass this from netcode (B-07), bots (B-15), or program-mirror tests.
 */
export interface MoveRateLimitState {
  /** Current ER slot (`Clock::get()?.slot`). */
  readonly nowSlot: number;
  /** Previously accepted moves (may include entries older than the window; pruned automatically). */
  readonly recentMoves: readonly MoveWindowEntry[];
  /** Slot duration in milliseconds used to derive `windowSlots` (50 local, 10 devnet). */
  readonly msPerSlot?: number;
  /** Explicit override for `MOVE_WINDOW_SLOTS` (defaults to `round(1000 / msPerSlot)`). */
  readonly windowSlots?: number;
  /** Explicit override for `MAX_MOVES_PER_WINDOW` (defaults to 12 per S-SP1 §5.3). */
  readonly maxMovesPerWindow?: number;
}

/**
 * Full context for deterministic move validation.
 */
export interface MoveValidationContext {
  /** The moving player's own base slot index (`0..5`), or `null`/`undefined` if unassigned. */
  readonly playerBaseIndex?: number | null;
  /** True when the player is carrying a creature (tightens max step and rolling budget). */
  readonly carrying?: boolean;
  /** True when the player is stunned. */
  readonly stunned?: boolean;
  /** Onchain stun expiry slot (`PlayerState.stunned_until_slot`). Stunned while `nowSlot < stunnedUntilSlot`. */
  readonly stunnedUntilSlot?: number;
  /** Current ER slot for slot-based stun/lock checks (falls back to `rateLimit.nowSlot`). */
  readonly nowSlot?: number;
  /** Dynamic active/lock state per base slot. */
  readonly bases?: readonly BaseAccessState[];
  /** Optional S-SP1 rolling window rate-limit + distance-budget state. */
  readonly rateLimit?: MoveRateLimitState;
  /** Arena geometry contract (defaults to `ARENA_CONTRACT`). */
  readonly arena?: ArenaContract;
}

export interface MoveInputVector {
  readonly x: number;
  readonly y: number;
}

export interface LocalMovementState {
  /** Committed integer pixel X (`u16`). */
  readonly x: number;
  /** Committed integer pixel Y (`u16`). */
  readonly y: number;
  /** Sub-pixel X remainder carried between frames. */
  readonly remX: number;
  /** Sub-pixel Y remainder carried between frames. */
  readonly remY: number;
  /** Last non-zero unit facing X. */
  readonly facingX: number;
  /** Last non-zero unit facing Y. */
  readonly facingY: number;
}

export interface StepMovementResult {
  readonly state: LocalMovementState;
  /** True when the integer `(x, y)` coordinate changed on this step. */
  readonly moved: boolean;
  /** Rejection reason if the full desired step was blocked, otherwise `null`. */
  readonly blockedReason: MoveRejectReason | null;
}
