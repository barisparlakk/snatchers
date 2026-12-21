import type { MoveVector } from "./types";

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface JoystickOptions {
  /** Maximum travel distance of the stick knob in CSS pixels. Defaults to 50. */
  readonly maxRadius?: number;
  /** Fraction of `maxRadius` treated as a dead zone (0..1). Defaults to 0.12. */
  readonly deadZoneRatio?: number;
}

export interface JoystickSample {
  /** Movement vector with magnitude in [0, 1] (0 inside dead zone, smoothly ramped to 1 at maxRadius). */
  readonly vector: MoveVector;
  /** Visual knob displacement from the stick origin, clamped to `maxRadius`. */
  readonly knobOffset: Point2D;
  /** Normalized deflection magnitude after dead-zone remapping, in [0, 1]. */
  readonly magnitude: number;
  /** True when pointer deflection exceeds the dead zone. */
  readonly active: boolean;
}

export const DEFAULT_JOYSTICK_MAX_RADIUS = 50;
export const DEFAULT_JOYSTICK_DEAD_ZONE_RATIO = 0.12;

const ZERO_POINT: Point2D = { x: 0, y: 0 };
const ZERO_SAMPLE: JoystickSample = {
  vector: ZERO_POINT,
  knobOffset: ZERO_POINT,
  magnitude: 0,
  active: false,
};

/**
 * Computes a virtual joystick sample from an anchor origin and current pointer position.
 * Applies a configurable radial dead zone (~12% by default), smoothly remaps remaining
 * travel to [0, 1], and clamps deflection to `maxRadius`.
 */
export function computeJoystickSample(
  origin: Point2D,
  current: Point2D,
  options: JoystickOptions = {},
): JoystickSample {
  const maxRadius = options.maxRadius ?? DEFAULT_JOYSTICK_MAX_RADIUS;
  const deadZoneRatio = options.deadZoneRatio ?? DEFAULT_JOYSTICK_DEAD_ZONE_RATIO;

  if (
    !Number.isFinite(origin.x) ||
    !Number.isFinite(origin.y) ||
    !Number.isFinite(current.x) ||
    !Number.isFinite(current.y) ||
    !Number.isFinite(maxRadius) ||
    maxRadius <= 0 ||
    !Number.isFinite(deadZoneRatio)
  ) {
    return ZERO_SAMPLE;
  }

  const dx = current.x - origin.x;
  const dy = current.y - origin.y;
  const distance = Math.hypot(dx, dy);

  if (distance === 0 || !Number.isFinite(distance)) {
    return ZERO_SAMPLE;
  }

  const clampedDistance = Math.min(distance, maxRadius);
  const unitX = dx / distance;
  const unitY = dy / distance;

  const knobOffset: Point2D = {
    x: unitX * clampedDistance,
    y: unitY * clampedDistance,
  };

  const normalizedDeadZone = Math.max(0, deadZoneRatio);
  if (normalizedDeadZone >= 1) {
    return {
      vector: ZERO_POINT,
      knobOffset,
      magnitude: 0,
      active: false,
    };
  }

  const deadZonePx = maxRadius * normalizedDeadZone;
  if (distance <= deadZonePx) {
    return {
      vector: ZERO_POINT,
      knobOffset,
      magnitude: 0,
      active: false,
    };
  }

  const magnitude = Math.min(
    1,
    (clampedDistance - deadZonePx) / (maxRadius - deadZonePx),
  );

  return {
    vector: {
      x: unitX * magnitude,
      y: unitY * magnitude,
    },
    knobOffset,
    magnitude,
    active: true,
  };
}

/**
 * Convenience wrapper returning only the normalized movement vector for a joystick deflection.
 */
export function computeJoystickVector(
  origin: Point2D,
  current: Point2D,
  options: JoystickOptions = {},
): MoveVector {
  return computeJoystickSample(origin, current, options).vector;
}
