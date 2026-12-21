export const DEFAULT_HIT_STOP_MS = 80;

export interface HitStopStepResult {
  /** Time delta to advance visual rendering by (0 while frozen). */
  readonly renderDeltaMs: number;
  /** Render time scale in [0, 1] for this frame. */
  readonly timeScale: number;
  /** True if freeze time still remains after this step. */
  readonly active: boolean;
  /** Remaining freeze duration in milliseconds after this step. */
  readonly remainingMs: number;
}

/**
 * Freeze-frame for a tag impact (80 ms by default). It only scales the delta handed to
 * visuals: simulation, network and input must keep using the raw frame delta.
 */
export class HitStopController {
  private remainingMs = 0;
  private reducedMotion: boolean;

  constructor(reducedMotion = false) {
    this.reducedMotion = reducedMotion;
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.remainingMs = 0;
    }
  }

  public trigger(durationMs: number = DEFAULT_HIT_STOP_MS): void {
    if (this.reducedMotion) return;
    if (!Number.isFinite(durationMs) || durationMs <= 0) return;
    this.remainingMs = Math.max(this.remainingMs, durationMs);
  }

  public reset(): void {
    this.remainingMs = 0;
  }

  public isActive(): boolean {
    return this.remainingMs > 0;
  }

  public getRemainingMs(): number {
    return this.remainingMs;
  }

  public getTimeScale(): number {
    return this.remainingMs > 0 ? 0 : 1;
  }

  /**
   * Advances the hit-stop timer by `rawDeltaMs` and returns the scaled render delta.
   * When a frame straddles the end of the freeze window, the post-freeze remainder is
   * returned cleanly so total rendered time stays continuous.
   */
  public step(rawDeltaMs: number): HitStopStepResult {
    const safeDelta = Number.isFinite(rawDeltaMs) && rawDeltaMs > 0 ? rawDeltaMs : 0;

    if (this.reducedMotion || this.remainingMs <= 0) {
      this.remainingMs = 0;
      return {
        renderDeltaMs: safeDelta,
        timeScale: 1,
        active: false,
        remainingMs: 0,
      };
    }

    if (safeDelta === 0) {
      return {
        renderDeltaMs: 0,
        timeScale: 0,
        active: true,
        remainingMs: this.remainingMs,
      };
    }

    if (safeDelta < this.remainingMs) {
      this.remainingMs = Math.max(0, this.remainingMs - safeDelta);
      return {
        renderDeltaMs: 0,
        timeScale: 0,
        active: this.remainingMs > 0,
        remainingMs: this.remainingMs,
      };
    }

    const renderDeltaMs = safeDelta - this.remainingMs;
    this.remainingMs = 0;

    return {
      renderDeltaMs,
      timeScale: renderDeltaMs / safeDelta,
      active: false,
      remainingMs: 0,
    };
  }
}
