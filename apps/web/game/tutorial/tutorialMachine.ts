export type TutorialStep = "move" | "buy" | "place" | "steal";

export const TUTORIAL_STEPS: readonly TutorialStep[] = ["move", "buy", "place", "steal"];

/**
 * - `waiting`: created, but the round has not started yet. Nothing is shown.
 * - `active`: guiding the player.
 * - `completed` / `skipped` / `ended` (bell): finished for good.
 */
export type TutorialStatus = "waiting" | "active" | "completed" | "skipped" | "ended";

export interface TutorialObservation {
  readonly nowMs: number;
  /** Distance the local player has walked. Only differences matter. */
  readonly distanceMovedPx: number;
  readonly carrying: null | "bought" | "stolen";
  /** Creatures on the local player's own pedestals. */
  readonly ownedCount: number;
  /** Creatures the local player has stolen and brought home. */
  readonly stolenCount: number;
  readonly insideOwnBase: boolean;
  /** True while a rival is carrying one of the local player's creatures. */
  readonly beingRobbed: boolean;
  readonly roundRunning: boolean;
}

export interface TutorialState {
  readonly status: TutorialStatus;
  readonly step: TutorialStep;
  readonly stepIndex: number;
  /** The card has shrunk to a one-line hint because the step sat unfinished. */
  readonly compact: boolean;
  /** The card has stepped aside for the robbery alert. */
  readonly sidelined: boolean;
  /** Time the current step has been on screen, robbery time excluded. */
  readonly stepVisibleMs: number;
  /** When the player was first seen empty-handed on the place step. */
  readonly emptyHandedSinceMs: number | null;
  readonly lastNowMs: number;
  readonly baselineDistancePx: number;
  readonly baselineOwnedCount: number;
  readonly baselineStolenCount: number;
  /** Goes up once each time a step is entered, so each entry is announced once. */
  readonly announcementId: number;
}

/** Distance that finishes the move step. */
export const MOVE_THRESHOLD_PX = 96;

/** Time on one step before the card shrinks to a one-line hint. */
export const IDLE_SHRINK_MS = 12_000;

/** Time the steal step stays up before it dismisses itself. */
export const STEAL_AUTO_DISMISS_MS = 6_000;

/**
 * Player and base accounts can update a moment apart, so an empty-handed player on
 * the place step only counts as having dropped the creature after this long.
 */
export const DROP_GRACE_MS = 1_000;

/**
 * Pass the current observation when replaying mid-round, so creatures the player
 * already owns do not complete the steps.
 */
export function createTutorialState(
  replayFrom?: Pick<TutorialObservation, "ownedCount" | "stolenCount">,
): TutorialState {
  return {
    status: "waiting",
    step: "move",
    stepIndex: 0,
    compact: false,
    sidelined: false,
    stepVisibleMs: 0,
    emptyHandedSinceMs: null,
    lastNowMs: 0,
    baselineDistancePx: 0,
    baselineOwnedCount: replayFrom?.ownedCount ?? 0,
    baselineStolenCount: replayFrom?.stolenCount ?? 0,
    announcementId: 0,
  };
}

export function isTutorialFinished(state: TutorialState): boolean {
  return state.status !== "waiting" && state.status !== "active";
}

export function isTutorialCardVisible(state: TutorialState): boolean {
  return state.status === "active" && !state.sidelined;
}

export function skipTutorial(state: TutorialState): TutorialState {
  return isTutorialFinished(state) ? state : { ...state, status: "skipped", sidelined: false };
}

function enterStep(state: TutorialState, stepIndex: number): TutorialState {
  return {
    ...state,
    step: TUTORIAL_STEPS[stepIndex],
    stepIndex,
    compact: false,
    stepVisibleMs: 0,
    emptyHandedSinceMs: null,
    announcementId: state.announcementId + 1,
  };
}

/** The furthest step the player's actions have earned, whatever order they did them in. */
function earnedStepIndex(state: TutorialState, obs: TutorialObservation): number {
  if (obs.ownedCount > state.baselineOwnedCount) return 3;
  if (obs.carrying === "bought") return 2;
  if (obs.distanceMovedPx - state.baselineDistancePx >= MOVE_THRESHOLD_PX) return 1;
  return 0;
}

/** Pure transition function: move, buy, place, steal. */
export function stepTutorial(state: TutorialState, obs: TutorialObservation): TutorialState {
  if (isTutorialFinished(state)) return state;

  if (!obs.roundRunning) {
    // The lobby before the round is not the bell.
    return state.status === "waiting" ? state : { ...state, status: "ended", sidelined: false };
  }

  let next = state;
  if (state.status === "waiting") {
    next = enterStep(
      {
        ...state,
        status: "active",
        baselineDistancePx: obs.distanceMovedPx,
        lastNowMs: obs.nowMs,
      },
      0,
    );
  }

  if (obs.carrying === "stolen" || obs.stolenCount > next.baselineStolenCount) {
    return {
      ...next,
      status: "completed",
      step: "steal",
      stepIndex: 3,
      sidelined: false,
      lastNowMs: obs.nowMs,
    };
  }

  // On a replay the player may lose a creature for good; placing the next one still counts.
  if (!obs.beingRobbed && obs.ownedCount < next.baselineOwnedCount) {
    next = { ...next, baselineOwnedCount: obs.ownedCount };
  }

  const elapsedMs = next.sidelined ? 0 : Math.max(0, obs.nowMs - next.lastNowMs);
  next = {
    ...next,
    lastNowMs: obs.nowMs,
    sidelined: obs.beingRobbed,
    stepVisibleMs: next.stepVisibleMs + elapsedMs,
  };

  const earned = earnedStepIndex(next, obs);
  if (earned > next.stepIndex) return enterStep(next, earned);

  if (next.step === "place") {
    if (obs.carrying !== null) {
      next = { ...next, emptyHandedSinceMs: null };
    } else if (next.emptyHandedSinceMs === null) {
      next = { ...next, emptyHandedSinceMs: obs.nowMs };
    } else if (obs.nowMs - next.emptyHandedSinceMs >= DROP_GRACE_MS) {
      return enterStep(next, 1);
    }
  }

  if (next.sidelined) return next;

  if (next.step === "steal" && next.stepVisibleMs >= STEAL_AUTO_DISMISS_MS) {
    return { ...next, status: "completed" };
  }

  return next.stepVisibleMs >= IDLE_SHRINK_MS ? { ...next, compact: true } : next;
}
