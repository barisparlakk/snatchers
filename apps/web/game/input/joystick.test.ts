import { describe, expect, it } from "vitest";
import {
  DEFAULT_JOYSTICK_DEAD_ZONE_RATIO,
  DEFAULT_JOYSTICK_MAX_RADIUS,
  computeJoystickSample,
  computeJoystickVector,
} from "./joystick";

describe("virtual joystick math", () => {
  const origin = { x: 100, y: 200 };

  it("returns zero vector at the origin and anywhere inside the dead zone", () => {
    const atOrigin = computeJoystickSample(origin, origin);
    expect(atOrigin.vector).toEqual({ x: 0, y: 0 });
    expect(atOrigin.knobOffset).toEqual({ x: 0, y: 0 });
    expect(atOrigin.magnitude).toBe(0);
    expect(atOrigin.active).toBe(false);

    // Default dead zone is 12% of 50px = 6px
    const deadZonePx = DEFAULT_JOYSTICK_MAX_RADIUS * DEFAULT_JOYSTICK_DEAD_ZONE_RATIO;
    const inside = computeJoystickSample(origin, { x: origin.x + deadZonePx - 0.5, y: origin.y });
    expect(inside.vector).toEqual({ x: 0, y: 0 });
    expect(inside.magnitude).toBe(0);
    expect(inside.active).toBe(false);
    expect(inside.knobOffset.x).toBeCloseTo(deadZonePx - 0.5, 6);

    const onBoundary = computeJoystickSample(origin, { x: origin.x + deadZonePx, y: origin.y });
    expect(onBoundary.vector).toEqual({ x: 0, y: 0 });
    expect(onBoundary.active).toBe(false);
  });

  it("remaps deflection smoothly from dead zone edge to maxRadius", () => {
    // Custom radius 100, dead zone 12% (12px) -> effective span 88px
    const mid = computeJoystickSample(
      origin,
      { x: origin.x + 56, y: origin.y }, // 12 + 44 = halfway between dead zone and max
      { maxRadius: 100, deadZoneRatio: 0.12 },
    );
    expect(mid.active).toBe(true);
    expect(mid.magnitude).toBeCloseTo(0.5, 6);
    expect(mid.vector.x).toBeCloseTo(0.5, 6);
    expect(mid.vector.y).toBeCloseTo(0, 6);
    expect(mid.knobOffset).toEqual({ x: 56, y: 0 });

    // Just outside dead zone starts near 0 (no discontinuous jump)
    const bareEdge = computeJoystickSample(
      origin,
      { x: origin.x + 12.88, y: origin.y },
      { maxRadius: 100, deadZoneRatio: 0.12 },
    );
    expect(bareEdge.active).toBe(true);
    expect(bareEdge.magnitude).toBeCloseTo(0.01, 4);
  });

  it("clamps vector magnitude to 1 and knob offset to maxRadius beyond max travel", () => {
    const farDiag = computeJoystickSample(
      origin,
      { x: origin.x + 300, y: origin.y - 400 },
      { maxRadius: 50, deadZoneRatio: 0.12 },
    );
    expect(farDiag.active).toBe(true);
    expect(farDiag.magnitude).toBeCloseTo(1, 6);
    expect(farDiag.vector.x).toBeCloseTo(0.6, 6);
    expect(farDiag.vector.y).toBeCloseTo(-0.8, 6);
    expect(Math.hypot(farDiag.vector.x, farDiag.vector.y)).toBeCloseTo(1, 6);
    expect(farDiag.knobOffset.x).toBeCloseTo(30, 6);
    expect(farDiag.knobOffset.y).toBeCloseTo(-40, 6);
    expect(Math.hypot(farDiag.knobOffset.x, farDiag.knobOffset.y)).toBeCloseTo(50, 6);
  });

  it("normalizes diagonal partial deflection cleanly across all quadrants", () => {
    const upLeft = computeJoystickVector(
      origin,
      { x: origin.x - 100, y: origin.y - 100 },
      { maxRadius: 60, deadZoneRatio: 0.12 },
    );
    expect(upLeft.x).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(upLeft.y).toBeCloseTo(-Math.SQRT1_2, 6);
    expect(Math.hypot(upLeft.x, upLeft.y)).toBeCloseTo(1, 6);

    const downRight = computeJoystickVector(
      origin,
      { x: origin.x + 100, y: origin.y + 100 },
      { maxRadius: 60, deadZoneRatio: 0.12 },
    );
    expect(downRight.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(downRight.y).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it("handles edge cases (zero dead zone, invalid radius, non-finite inputs) safely", () => {
    const noDeadZone = computeJoystickSample(
      origin,
      { x: origin.x + 25, y: origin.y },
      { maxRadius: 50, deadZoneRatio: 0 },
    );
    expect(noDeadZone.vector.x).toBeCloseTo(0.5, 6);
    expect(noDeadZone.active).toBe(true);

    expect(
      computeJoystickVector(origin, { x: origin.x + 20, y: origin.y }, { maxRadius: 0 }),
    ).toEqual({ x: 0, y: 0 });
    expect(
      computeJoystickVector(origin, { x: Number.NaN, y: origin.y }),
    ).toEqual({ x: 0, y: 0 });
    expect(
      computeJoystickVector(origin, { x: origin.x + 100, y: origin.y }, { deadZoneRatio: 1 }),
    ).toEqual({ x: 0, y: 0 });
  });
});
