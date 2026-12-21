import {
  BASE_SPEED_PX_PER_SEC,
  CARRYING_SPEED_PX_PER_SEC,
  CARRYING_SPEED_RATIO,
  CLIENT_SEND_INTERVAL_MS,
  ER_SLOT_TIME_MS,
  MAX_STEP_PX,
} from "../constants.js";

/**
 * Unencumbered max single-move Euclidean step in pixels (from `game-config.json` & S-SP1 §5.2).
 */
export const MAX_STEP_BASE_PX = MAX_STEP_PX;

/**
 * Provisional carrying max single-move Euclidean step in pixels:
 * `Math.ceil(MAX_STEP_PX * CARRYING_SPEED_RATIO)` (S-SP1 §5.2 measured 20 px at ratio 0.6).
 * Not yet in `game-config.json`.
 */
export const MAX_STEP_CARRYING_PX = Math.ceil(MAX_STEP_PX * CARRYING_SPEED_RATIO);

/**
 * Rolling window span in milliseconds for the S-SP1 §5.3 move rate-limit and distance budget.
 */
export const MOVE_WINDOW_MS = 1000;

/**
 * Provisional max accepted moves per 1.0 s rolling window (S-SP1 §5.3: 10 Hz + 2 burst headroom).
 */
export const MAX_MOVES_PER_WINDOW = 12;

/**
 * Provisional 1.0 s rolling distance headroom multiplier (S-SP1 §5.3: 1.20x nominal speed).
 */
export const ROLLING_DISTANCE_HEADROOM = 1.2;

/**
 * Provisional max rolling 1.0 s travel distance unencumbered (S-SP1 §5.3: 240 px).
 */
export const MAX_ROLLING_DIST_BASE_PX = Math.round(
  BASE_SPEED_PX_PER_SEC * ROLLING_DISTANCE_HEADROOM,
);

/**
 * Provisional max rolling 1.0 s travel distance while carrying:
 * `Math.round(CARRYING_SPEED_PX_PER_SEC * ROLLING_DISTANCE_HEADROOM)` (S-SP1 §5.3 measured 144 px at 120 px/s).
 */
export const MAX_ROLLING_DIST_CARRYING_PX = Math.round(
  CARRYING_SPEED_PX_PER_SEC * ROLLING_DISTANCE_HEADROOM,
);

/**
 * Measured live MagicBlock devnet ER slot duration (S-SP1 §3.4: ~100 slots/s).
 */
export const DEVNET_ER_SLOT_TIME_MS = 10;

/**
 * Local `ephemeral-validator` slot duration (from `game-config.json` & S-SP1 §3.1: 20 slots/s).
 */
export const LOCAL_ER_SLOT_TIME_MS = ER_SLOT_TIME_MS;

/**
 * Cap per-frame simulation delta to one client send interval (100 ms) so tab-switch hitches
 * never request a single frame step exceeding `maxStepPx`.
 */
export const MAX_FRAME_DELTA_MS = CLIENT_SEND_INTERVAL_MS;

/**
 * Converts a slot duration in ms to `MOVE_WINDOW_SLOTS = round(1000 / msPerSlot)` (S-SP1 §5.3).
 * Returns `100` for devnet (10 ms/slot) and `20` for local (50 ms/slot).
 */
export function getMoveWindowSlots(msPerSlot: number = ER_SLOT_TIME_MS): number {
  if (!Number.isFinite(msPerSlot) || msPerSlot <= 0) {
    return Math.round(MOVE_WINDOW_MS / ER_SLOT_TIME_MS);
  }
  return Math.max(1, Math.round(MOVE_WINDOW_MS / msPerSlot));
}

export function getMoveSpeedPxPerSec(carrying: boolean): number {
  return carrying ? CARRYING_SPEED_PX_PER_SEC : BASE_SPEED_PX_PER_SEC;
}

export function getMaxStepPx(carrying: boolean): number {
  return carrying ? MAX_STEP_CARRYING_PX : MAX_STEP_BASE_PX;
}

export function getMaxRollingDistancePx(carrying: boolean): number {
  return carrying ? MAX_ROLLING_DIST_CARRYING_PX : MAX_ROLLING_DIST_BASE_PX;
}
