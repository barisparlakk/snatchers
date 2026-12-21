import { TAG_RANGE_PX } from "shared";
import { actionTargetKey, type BotIntent, type Rejection } from "./types.js";

const REJECTION_WINDOW_TICKS = 100; // 10 s sliding window at 10 Hz
const MAX_REJECTIONS_BEFORE_ABANDON = 3;
const DEFAULT_ABANDON_COOLDOWN_TICKS = 60;

interface ActionRejectionState {
  timestamps: number[];
  moveTicksRequired: number;
  requiredRangePx: number;
}

export interface RejectionRecordResult {
  readonly key: string;
  readonly countInWindow: number;
  readonly abandoned: boolean;
}

export interface RejectionTracker {
  /** Records a non-move action dispatch so delayed views do not trigger duplicate sends. */
  recordDispatch(intent: BotIntent, tickCount: number, debounceTicks: number): void;
  /** True when `key` is still within its post-dispatch in-flight debounce window. */
  isInFlight(key: string, tickCount: number): boolean;
  /** Clears in-flight debounce for `key` (e.g. when view confirms state changed or action failed). */
  clearInFlight(key: string): void;
  /** True when `key` is currently on cooldown after rejections or abandonment. */
  isOnCooldown(key: string, tickCount: number): boolean;
  /** Explicitly puts `key` on cooldown until `tickCount + durationTicks`. */
  setCooldown(key: string, tickCount: number, durationTicks: number): void;
  /** Returns tightened approach range for `key` after `NotInRange` rejections. */
  getRequiredRangePx(key: string, tickCount: number, defaultRangePx?: number): number;
  /** True if `key` must wait for at least one move closer after `NotInRange`. */
  mustMoveBeforeRetry(key: string, tickCount: number): boolean;
  /** Decrements move-closer counters whenever the bot emits a move. */
  onMoved(): void;
  /**
   * Records a rejection for a non-move intent.
   * Automatically triggers abandonment + cooldown after 3 rejections in the 10 s window.
   */
  recordRejection(
    intent: BotIntent,
    rejection: Rejection,
    tickCount: number,
    baseRangePx: number,
    debounceTicks: number,
  ): RejectionRecordResult;
  /** Explicitly abandons `key` for `cooldownTicks` and clears its active retry record. */
  abandon(key: string, tickCount: number, cooldownTicks?: number): void;
}

export function createRejectionTracker(): RejectionTracker {
  const inFlightUntilTick = new Map<string, number>();
  const cooldownUntilTick = new Map<string, number>();
  const rejectionStates = new Map<string, ActionRejectionState>();

  const pruneState = (
    key: string,
    tickCount: number,
  ): ActionRejectionState | undefined => {
    const st = rejectionStates.get(key);
    if (!st) return undefined;
    const cutoff = tickCount - REJECTION_WINDOW_TICKS;
    if (st.timestamps.length > 0 && st.timestamps[0]! < cutoff) {
      st.timestamps = st.timestamps.filter((t) => t >= cutoff);
    }
    if (st.timestamps.length === 0) {
      rejectionStates.delete(key);
      return undefined;
    }
    return st;
  };

  const recordDispatch = (
    intent: BotIntent,
    tickCount: number,
    debounceTicks: number,
  ): void => {
    const key = actionTargetKey(intent);
    inFlightUntilTick.set(key, tickCount + Math.max(1, debounceTicks));
    if (intent.kind === "lockDoor") {
      cooldownUntilTick.set(key, tickCount + Math.max(12, debounceTicks + 4));
    }
  };

  const isInFlight = (key: string, tickCount: number): boolean => {
    const until = inFlightUntilTick.get(key);
    return until !== undefined && tickCount < until;
  };

  const clearInFlight = (key: string): void => {
    inFlightUntilTick.delete(key);
  };

  const isOnCooldown = (key: string, tickCount: number): boolean => {
    const until = cooldownUntilTick.get(key);
    return until !== undefined && tickCount < until;
  };

  const setCooldown = (
    key: string,
    tickCount: number,
    durationTicks: number,
  ): void => {
    const nextUntil = tickCount + durationTicks;
    const prev = cooldownUntilTick.get(key) ?? 0;
    if (nextUntil > prev) {
      cooldownUntilTick.set(key, nextUntil);
    }
  };

  const getRequiredRangePx = (
    key: string,
    tickCount: number,
    defaultRangePx = TAG_RANGE_PX,
  ): number => {
    const st = pruneState(key, tickCount);
    if (!st) return defaultRangePx;
    return Math.min(defaultRangePx, st.requiredRangePx);
  };

  const mustMoveBeforeRetry = (key: string, tickCount: number): boolean => {
    const st = pruneState(key, tickCount);
    return st !== undefined && st.moveTicksRequired > 0;
  };

  const onMoved = (): void => {
    for (const st of rejectionStates.values()) {
      if (st.moveTicksRequired > 0) {
        st.moveTicksRequired -= 1;
      }
    }
  };

  const abandon = (
    key: string,
    tickCount: number,
    cooldownTicks = DEFAULT_ABANDON_COOLDOWN_TICKS,
  ): void => {
    setCooldown(key, tickCount, cooldownTicks);
    inFlightUntilTick.delete(key);
    rejectionStates.delete(key);
  };

  const recordRejection = (
    intent: BotIntent,
    rejection: Rejection,
    tickCount: number,
    baseRangePx: number,
    debounceTicks: number,
  ): RejectionRecordResult => {
    const key = actionTargetKey(intent);
    inFlightUntilTick.delete(key);

    let st = pruneState(key, tickCount);
    if (!st) {
      st = {
        timestamps: [],
        moveTicksRequired: 0,
        requiredRangePx: baseRangePx,
      };
      rejectionStates.set(key, st);
    }
    st.timestamps.push(tickCount);
    const count = st.timestamps.length;

    if (count >= MAX_REJECTIONS_BEFORE_ABANDON) {
      const cd = Math.max(DEFAULT_ABANDON_COOLDOWN_TICKS, debounceTicks * 4);
      abandon(key, tickCount, cd);
      return { key, countInWindow: count, abandoned: true };
    }

    if (rejection === "NotInRange") {
      st.moveTicksRequired = 1;
      st.requiredRangePx =
        count === 1
          ? Math.max(8, baseRangePx - 14)
          : Math.max(6, baseRangePx - 26);
    }

    return { key, countInWindow: count, abandoned: false };
  };

  return {
    recordDispatch,
    isInFlight,
    clearInFlight,
    isOnCooldown,
    setCooldown,
    getRequiredRangePx,
    mustMoveBeforeRetry,
    onMoved,
    recordRejection,
    abandon,
  };
}
