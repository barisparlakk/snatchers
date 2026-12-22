import type { PublicKey } from "@solana/web3.js";
import {
  ARENA_CONTRACT,
  CLIENT_SEND_INTERVAL_MS,
  MOVE_WINDOW_MS,
  getMaxRollingDistancePx,
  isInsideBase,
  validateMove,
  type MoveValidationContext,
  type PointPx,
} from "shared";
import { SNATCHERS_PROGRAM_ID } from "./constants.js";
import { findBasePda, resolveRoomAddress, type U64Input } from "./pda.js";
import type { SendMoveResult } from "./sender.js";

/**
 * Index of the rival base that contains `point`, or null. `move_player` needs that base account as
 * `rivalBase` for the step that enters it, or it answers `InvalidRoomAccounts`. Pass it for every
 * step that ends inside: the entering step can get lost, and the program ignores a spare account.
 */
export function rivalBaseAt(point: PointPx, ownBaseIdx: number): number | null {
  const base = ARENA_CONTRACT.bases.find(
    (candidate) => candidate.index !== ownBaseIdx && isInsideBase(point, candidate),
  );
  return base?.index ?? null;
}

/** The `rivalBase` account for a step to `to`, or null when `to` is in no rival base. */
export function rivalBaseForMove(params: {
  room: U64Input | PublicKey;
  to: PointPx;
  ownBaseIdx: number;
  programId?: PublicKey;
}): PublicKey | null {
  const index = rivalBaseAt(params.to, params.ownBaseIdx);
  if (index === null) return null;
  const programId = params.programId ?? SNATCHERS_PROGRAM_ID;
  return findBasePda(resolveRoomAddress(params.room, programId), index, programId)[0];
}

export interface MoveSenderOptions {
  /** Last position the chain confirmed. */
  start: PointPx;
  ownBaseIdx: number;
  /** Sends one step. `SnatchersClient.createMoveSender` wires this to `sendMove`. */
  send: (to: PointPx, rivalBaseIdx: number | null) => Promise<SendMoveResult>;
  /** Minimum time between two sends. Defaults to `CLIENT_SEND_INTERVAL_MS` (10 per second). */
  intervalMs?: number;
  /** Carry state, stun and door locks right now, so that no step is sent that can only fail. */
  getContext?: () => Omit<MoveValidationContext, "playerBaseIndex">;
  onSent?: (to: PointPx, result: SendMoveResult) => void;
  /** The RPC refused a step. Program rejections don't show up here; watch `PlayerState`. */
  onError?: (error: unknown, to: PointPx) => void;
  /** Sent steps didn't reach the chain. They are sent again from the confirmed position. */
  onRewind?: (confirmed: PointPx) => void;
  /** No queued position can be reached in one legal step. The queue is cleared. */
  onBlocked?: (from: PointPx) => void;
}

/** Bounds the queue when a tab was in the background. Older positions are dropped first. */
const MAX_QUEUED_POSITIONS = 120;
/** Sent steps count as lost when `confirm` reports no progress for this long. */
const STALL_MS = 600;
/** Slots don't tick exactly on time, so keep old steps in the speed budget a little longer. */
const BUDGET_WINDOW_MS = MOVE_WINDOW_MS + 100;

/**
 * Turns per-frame positions into `move_player` transactions the program accepts. Call `push` as
 * often as you like. Each interval it sends the furthest queued position that is one legal step
 * away, so a slow frame never turns into a `TooFast` jump or a cut through a wall corner.
 *
 * Moves are fire-and-forget and can overtake each other. One late step makes the program refuse
 * all that follow, because each is now too far from the confirmed position. Pass every
 * `PlayerState` update to `confirm`, and the sender goes back and repeats the missing steps.
 */
export class MoveSender {
  private readonly queue: PointPx[] = [];
  private readonly intervalMs: number;
  private lastSent: PointPx;
  /** Steps that were sent and not confirmed yet, oldest first. */
  private unconfirmed: PointPx[] = [];
  private confirmed: PointPx | undefined;
  private progressAt = 0;
  private recentSteps: { at: number; px: number }[] = [];
  private nextSendAt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(private readonly options: MoveSenderOptions) {
    this.lastSent = roundPoint(options.start);
    this.intervalMs = options.intervalMs ?? CLIENT_SEND_INTERVAL_MS;
  }

  /** The last position that was sent, or the start. */
  get position(): PointPx {
    return this.lastSent;
  }

  /** Queues the player's current local position. */
  push(x: number, y: number): void {
    if (this.stopped) return;
    const point = roundPoint({ x, y });
    const previous = this.queue.at(-1) ?? this.lastSent;
    if (previous.x === point.x && previous.y === point.y) return;
    this.queue.push(point);
    if (this.queue.length > MAX_QUEUED_POSITIONS) this.queue.shift();
    // The pending timer may be the long stall timer from when the queue was empty.
    clearTimeout(this.timer);
    this.timer = undefined;
    this.schedule();
  }

  /** Reports the position in a `PlayerState` update of this player. */
  confirm(x: number, y: number): void {
    if (this.stopped) return;
    const point = { x, y };
    const step = this.unconfirmed.findIndex((sent) => samePoint(sent, point));
    if (step >= 0) this.unconfirmed.splice(0, step + 1);
    if (step >= 0 || !this.confirmed || !samePoint(this.confirmed, point)) {
      this.progressAt = Date.now();
    }
    this.confirmed = point;
    this.schedule();
  }

  /** Drops the queue and continues from a confirmed position, for example after a rejection. */
  reset(x: number, y: number): void {
    this.queue.length = 0;
    this.unconfirmed = [];
    this.lastSent = roundPoint({ x, y });
  }

  stop(): void {
    this.stopped = true;
    this.queue.length = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    if (this.stopped || this.timer !== undefined) return;
    this.rewindIfStalled();
    let dueAt = this.nextSendAt;
    if (this.queue.length === 0) {
      if (!this.confirmed || this.unconfirmed.length === 0) return;
      dueAt = this.progressAt + STALL_MS;
    }
    const wait = dueAt - Date.now();
    if (wait <= 0) {
      this.sendNext();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.schedule();
    }, wait);
  }

  private rewindIfStalled(): void {
    if (!this.confirmed || this.unconfirmed.length === 0) return;
    if (Date.now() - this.progressAt < STALL_MS) return;
    this.queue.unshift(...this.unconfirmed);
    this.unconfirmed = [];
    this.lastSent = this.confirmed;
    this.options.onRewind?.(this.confirmed);
  }

  private sendNext(): void {
    const from = this.lastSent;
    const context = { ...this.options.getContext?.(), playerBaseIndex: this.options.ownBaseIdx };
    let index = this.queue.length - 1;
    const now = Date.now();
    this.recentSteps = this.recentSteps.filter((step) => now - step.at < BUDGET_WINDOW_MS);
    const budget =
      getMaxRollingDistancePx(context.carrying === true) -
      this.recentSteps.reduce((sum, step) => sum + step.px, 0);
    let overBudget = false;
    for (; index >= 0; index--) {
      const candidate = this.queue[index]!;
      if (!validateMove(from, candidate, context).ok) continue;
      if (distance(from, candidate) <= budget) break;
      overBudget = true;
    }
    if (index < 0) {
      if (overBudget) {
        this.nextSendAt = now + this.intervalMs;
        this.schedule();
        return;
      }
      this.queue.length = 0;
      this.options.onBlocked?.(from);
      return;
    }
    const to = this.queue[index]!;
    this.queue.splice(0, index + 1);
    if (samePoint(to, from)) {
      this.schedule();
      return;
    }
    this.lastSent = to;
    this.nextSendAt = now + this.intervalMs;
    this.recentSteps.push({ at: now, px: distance(from, to) });
    if (this.unconfirmed.length === 0) this.progressAt = now;
    if (this.confirmed) this.unconfirmed.push(to);
    this.options.send(to, rivalBaseAt(to, this.options.ownBaseIdx)).then(
      (result) => this.options.onSent?.(to, result),
      (error: unknown) => this.options.onError?.(error, to),
    );
    this.schedule();
  }
}

function samePoint(a: PointPx, b: PointPx): boolean {
  return a.x === b.x && a.y === b.y;
}

function distance(a: PointPx, b: PointPx): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function roundPoint(point: PointPx): PointPx {
  return { x: Math.round(point.x), y: Math.round(point.y) };
}
