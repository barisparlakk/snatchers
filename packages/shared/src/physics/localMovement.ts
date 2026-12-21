import { MAX_FRAME_DELTA_MS, getMoveSpeedPxPerSec } from "./constants.js";
import type {
  LocalMovementState,
  MoveInputVector,
  MoveValidationContext,
  PointPx,
  StepMovementResult,
} from "./types.js";
import { validateMove } from "./validateMove.js";

const INPUT_EPSILON = 1e-6;

export function createLocalMovementState(
  x: number,
  y: number,
  facingX = 0,
  facingY = 1,
): LocalMovementState {
  return {
    x: Math.round(x),
    y: Math.round(y),
    remX: 0,
    remY: 0,
    facingX,
    facingY,
  };
}

function slideAxisFirst(
  from: PointPx,
  targetX: number,
  targetY: number,
  firstAxis: "x" | "y",
  ctx: MoveValidationContext,
): { x: number; y: number; distSq: number } {
  let curX = from.x;
  let curY = from.y;

  const advanceX = () => {
    const step = targetX > curX ? 1 : -1;
    while (curX !== targetX) {
      const nextX = curX + step;
      if (validateMove(from, { x: nextX, y: curY }, ctx).ok) {
        curX = nextX;
      } else {
        break;
      }
    }
  };

  const advanceY = () => {
    const step = targetY > curY ? 1 : -1;
    while (curY !== targetY) {
      const nextY = curY + step;
      if (validateMove(from, { x: curX, y: nextY }, ctx).ok) {
        curY = nextY;
      } else {
        break;
      }
    }
  };

  if (firstAxis === "x") {
    advanceX();
    advanceY();
  } else {
    advanceY();
    advanceX();
  }

  const dx = curX - from.x;
  const dy = curY - from.y;
  return { x: curX, y: curY, distSq: dx * dx + dy * dy };
}

/**
 * Pure per-frame local movement solver with sub-pixel accumulation, diagonal normalization,
 * integer pixel output (`u16`), and smooth wall/locked-door sliding powered by `validateMove`.
 */
export function stepLocalMovement(
  state: LocalMovementState,
  input: MoveInputVector,
  deltaMs: number,
  ctx: MoveValidationContext = {},
): StepMovementResult {
  const from: PointPx = { x: state.x, y: state.y };

  // Respect stun immediately even if input is zero
  const stunCheck = validateMove(from, from, ctx);
  if (!stunCheck.ok && stunCheck.reason === "Stunned") {
    return {
      state: {
        ...state,
        remX: 0,
        remY: 0,
      },
      moved: false,
      blockedReason: "Stunned",
    };
  }

  const rawLen = Math.hypot(input.x, input.y);
  if (rawLen < INPUT_EPSILON || !Number.isFinite(deltaMs) || deltaMs <= 0) {
    return {
      state,
      moved: false,
      blockedReason: null,
    };
  }

  // Normalize diagonal vectors (preserve magnitude <= 1 for future analog sticks)
  const scale = rawLen > 1 ? 1 / rawLen : 1;
  const dirX = input.x * scale;
  const dirY = input.y * scale;
  const facingX = input.x / rawLen;
  const facingY = input.y / rawLen;

  const clampedDeltaMs = Math.min(MAX_FRAME_DELTA_MS, Math.max(0, deltaMs));
  const speed = getMoveSpeedPxPerSec(ctx.carrying === true);
  const moveX = dirX * speed * (clampedDeltaMs / 1000);
  const moveY = dirY * speed * (clampedDeltaMs / 1000);

  const targetFloatX = state.x + state.remX + moveX;
  const targetFloatY = state.y + state.remY + moveY;
  const candX = Math.round(targetFloatX);
  const candY = Math.round(targetFloatY);

  if (candX === state.x && candY === state.y) {
    return {
      state: {
        x: state.x,
        y: state.y,
        remX: targetFloatX - state.x,
        remY: targetFloatY - state.y,
        facingX,
        facingY,
      },
      moved: false,
      blockedReason: null,
    };
  }

  const fullResult = validateMove(from, { x: candX, y: candY }, ctx);
  if (fullResult.ok) {
    return {
      state: {
        x: candX,
        y: candY,
        remX: targetFloatX - candX,
        remY: targetFloatY - candY,
        facingX,
        facingY,
      },
      moved: true,
      blockedReason: null,
    };
  }

  // Slide along whichever axis ordering maximizes valid travel distance
  const xy = slideAxisFirst(from, candX, candY, "x", ctx);
  const yx = slideAxisFirst(from, candX, candY, "y", ctx);
  const best = yx.distSq > xy.distSq ? yx : xy;

  const remX = best.x === candX ? targetFloatX - candX : 0;
  const remY = best.y === candY ? targetFloatY - candY : 0;

  return {
    state: {
      x: best.x,
      y: best.y,
      remX,
      remY,
      facingX,
      facingY,
    },
    moved: best.x !== state.x || best.y !== state.y,
    blockedReason: fullResult.reason,
  };
}

/**
 * Stateful convenience wrapper around `stepLocalMovement` for scenes, netcode, and bots.
 */
export class LocalMovementController {
  private state: LocalMovementState;

  constructor(x: number, y: number, facingX = 0, facingY = 1) {
    this.state = createLocalMovementState(x, y, facingX, facingY);
  }

  public getState(): LocalMovementState {
    return this.state;
  }

  public getPosition(): PointPx {
    return { x: this.state.x, y: this.state.y };
  }

  /**
   * Snaps position to an authoritative integer pixel coordinate (e.g. spawn or reconciliation)
   * and resets sub-pixel remainders.
   */
  public setPosition(x: number, y: number, facingX?: number, facingY?: number): void {
    this.state = createLocalMovementState(
      x,
      y,
      facingX ?? this.state.facingX,
      facingY ?? this.state.facingY,
    );
  }

  public step(
    input: MoveInputVector,
    deltaMs: number,
    ctx: MoveValidationContext = {},
  ): StepMovementResult {
    const result = stepLocalMovement(this.state, input, deltaMs, ctx);
    this.state = result.state;
    return result;
  }
}
