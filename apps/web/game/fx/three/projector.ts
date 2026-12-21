import * as THREE from "three";
import { WORLD_PX_PER_UNIT } from "../../render3d/math";
import type { ViewportSize, WorldProjector } from "../arrowMath";

/** Roughly chest height, so markers sit on the character and not on the floor. */
const TARGET_HEIGHT_UNITS = 0.7;

/**
 * Builds the `project` prop of `FxOverlay` from the arena camera. Points behind the
 * camera come out mirrored by the perspective divide; they are flipped back and marked
 * off-screen so the thief arrow still points the right way.
 */
export function createWorldProjector(
  camera: THREE.Camera,
  getViewport: () => ViewportSize,
  tileSizePx: number = WORLD_PX_PER_UNIT,
): WorldProjector {
  const point = new THREE.Vector4();

  return (xPx, yPx) => {
    const { width, height } = getViewport();
    camera.updateMatrixWorld();
    point
      .set(xPx / tileSizePx, TARGET_HEIGHT_UNITS, yPx / tileSizePx, 1)
      .applyMatrix4(camera.matrixWorldInverse)
      .applyMatrix4(camera.projectionMatrix);

    // Dividing by |w| keeps the on-screen direction of points behind the camera
    const scale = Math.max(Math.abs(point.w), 1e-6);
    const ndcX = point.x / scale;
    const ndcY = point.y / scale;

    return {
      x: (ndcX * 0.5 + 0.5) * width,
      y: (-ndcY * 0.5 + 0.5) * height,
      onScreen: point.w > 0 && Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1,
    };
  };
}
