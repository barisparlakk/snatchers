import type { PointPx } from "shared";

/** Rivals are drawn this far in the past, so there is nearly always a newer sample to move to. */
export const INTERPOLATION_DELAY_MS = 150;
/** After a pause, start moving from this long before the new sample instead of sliding slowly. */
const MAX_SAMPLE_GAP_MS = 200;
/** Samples don't arrive evenly, so a speed is measured over at least this long. */
const SPEED_WINDOW_MS = 200;
const MAX_SAMPLES = 24;

interface Sample extends PointPx {
  readonly at: number;
}

export interface TrackPose extends PointPx {
  readonly facingX: number;
  readonly facingY: number;
}

/** Smooths one rival's confirmed positions. */
export class RemoteTrack {
  private readonly samples: Sample[] = [];
  private facing = { x: 0, y: 1 };

  push(at: number, x: number, y: number): void {
    const last = this.samples.at(-1);
    if (last && last.x === x && last.y === y) return;
    if (last && at - last.at > MAX_SAMPLE_GAP_MS) {
      this.samples.push({ at: at - MAX_SAMPLE_GAP_MS / 2, x: last.x, y: last.y });
    }
    this.samples.push({ at: Math.max(at, this.samples.at(-1)?.at ?? at), x, y });
    if (this.samples.length > MAX_SAMPLES) this.samples.splice(0, this.samples.length - MAX_SAMPLES);
  }

  /** Where the rival will be `aheadMs` after the newest sample, if they keep going. */
  ahead(aheadMs: number): PointPx | null {
    const newest = this.samples.at(-1);
    if (!newest) return null;
    const before = this.samples.findLast(({ at }) => at <= newest.at - SPEED_WINDOW_MS);
    const share = before ? aheadMs / (newest.at - before.at) : 0;
    return {
      x: newest.x + (newest.x - (before?.x ?? newest.x)) * share,
      y: newest.y + (newest.y - (before?.y ?? newest.y)) * share,
    };
  }

  pose(nowMs: number): TrackPose | null {
    const newest = this.samples.at(-1);
    if (!newest) return null;
    const at = nowMs - INTERPOLATION_DELAY_MS;
    let index = this.samples.length - 1;
    while (index > 0 && this.samples[index]!.at > at) index--;
    const from = this.samples[index]!;
    const to = this.samples[index + 1];
    let point: PointPx = from;
    if (to && at > from.at) {
      const share = Math.min(1, (at - from.at) / Math.max(1, to.at - from.at));
      point = { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
      this.face(to.x - from.x, to.y - from.y);
    }
    return { x: point.x, y: point.y, facingX: this.facing.x, facingY: this.facing.y };
  }

  private face(dx: number, dy: number): void {
    const length = Math.hypot(dx, dy);
    if (length > 0) this.facing = { x: dx / length, y: dy / length };
  }
}
