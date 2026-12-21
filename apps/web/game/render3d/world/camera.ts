import * as THREE from "three";
import type { ArenaContract, ArenaPx } from "../../render/types";
import { WORLD_PX_PER_UNIT, worldPxToScene } from "../math";

export const CAMERA_TILT_DEG = 55;
export const CAMERA_TILT_RAD = (CAMERA_TILT_DEG * Math.PI) / 180;
export const CAMERA_FOV_DEG = 38;

export const DESKTOP_REF_WIDTH_PX = 1280;
export const MOBILE_REF_WIDTH_PX = 375;
export const DESKTOP_VISIBLE_WORLD_PX = 1100;
export const MOBILE_VISIBLE_WORLD_PX = 520;
export const MAX_VISIBLE_WORLD_PX = 1240;

const LOOK_AHEAD_TILES = 1.15;
const FOLLOW_DAMPING = 7.5;
const LOOK_AHEAD_DAMPING = 6.0;

export interface CameraFraming {
  readonly viewportWidthPx: number;
  readonly viewportHeightPx: number;
  readonly aspect: number;
  readonly fovDeg: number;
  readonly tiltRad: number;
  readonly targetVisibleWorldPx: number;
  readonly targetVisibleTiles: number;
  readonly distance: number;
}

/**
 * Pure camera framing solver for the fixed ~55 deg diorama view.
 * At 1280x800 frames ~1100 world px horizontally (2-3 bases + belt);
 * at 375x667 frames ~520 world px horizontally.
 */
export function computeCameraFraming(
  viewportWidthPx: number,
  viewportHeightPx: number,
  fovDeg: number = CAMERA_FOV_DEG,
  tileSizePx: number = WORLD_PX_PER_UNIT,
): CameraFraming {
  const safeW = Number.isFinite(viewportWidthPx) && viewportWidthPx > 0 ? viewportWidthPx : DESKTOP_REF_WIDTH_PX;
  const safeH = Number.isFinite(viewportHeightPx) && viewportHeightPx > 0 ? viewportHeightPx : 800;
  const aspect = safeW / safeH;

  const t = Math.max(
    0,
    Math.min(1, (safeW - MOBILE_REF_WIDTH_PX) / (DESKTOP_REF_WIDTH_PX - MOBILE_REF_WIDTH_PX)),
  );
  // Allow modest widening above 1280px without over-zooming ultrawide screens
  const extraWide =
    safeW > DESKTOP_REF_WIDTH_PX
      ? Math.min(1, (safeW - DESKTOP_REF_WIDTH_PX) / 640) *
        (MAX_VISIBLE_WORLD_PX - DESKTOP_VISIBLE_WORLD_PX)
      : 0;
  const targetVisibleWorldPx =
    MOBILE_VISIBLE_WORLD_PX + (DESKTOP_VISIBLE_WORLD_PX - MOBILE_VISIBLE_WORLD_PX) * t + extraWide;

  const targetVisibleTiles = targetVisibleWorldPx / tileSizePx;
  const fovRad = (fovDeg * Math.PI) / 180;
  const tanHalfFov = Math.tan(fovRad / 2);

  // Horizontal span at look target = 2 * distance * tan(fov / 2) * aspect
  const distance = targetVisibleTiles / (2 * tanHalfFov * aspect);

  return {
    viewportWidthPx: safeW,
    viewportHeightPx: safeH,
    aspect,
    fovDeg,
    tiltRad: CAMERA_TILT_RAD,
    targetVisibleWorldPx: Number(targetVisibleWorldPx.toFixed(1)),
    targetVisibleTiles: Number(targetVisibleTiles.toFixed(3)),
    distance: Number(distance.toFixed(3)),
  };
}

/**
 * Computes the actual visible world width in pixels at the camera's look target plane.
 */
export function computeVisibleWorldWidthPx(
  distance: number,
  aspect: number,
  fovDeg: number = CAMERA_FOV_DEG,
  tileSizePx: number = WORLD_PX_PER_UNIT,
): number {
  const fovRad = (fovDeg * Math.PI) / 180;
  const visibleTiles = 2 * distance * Math.tan(fovRad / 2) * aspect;
  return visibleTiles * tileSizePx;
}

export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  private readonly arena: ArenaContract;
  private readonly lookTarget = new THREE.Vector3();
  private readonly lookAhead = new THREE.Vector2();
  private framing: CameraFraming;
  private reducedMotion = false;

  constructor(
    arena: ArenaContract,
    viewportWidthPx: number,
    viewportHeightPx: number,
    reducedMotion = false,
  ) {
    this.arena = arena;
    this.reducedMotion = reducedMotion;
    this.framing = computeCameraFraming(
      viewportWidthPx,
      viewportHeightPx,
      CAMERA_FOV_DEG,
      arena.tileSize,
    );
    this.camera = new THREE.PerspectiveCamera(
      this.framing.fovDeg,
      this.framing.aspect,
      0.5,
      180,
    );
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.lookAhead.set(0, 0);
    }
  }

  public getFraming(): CameraFraming {
    return this.framing;
  }

  public snapTo(playerPx: ArenaPx): void {
    const clamped = this.computeDesiredTarget(playerPx, 0, 0);
    this.lookAhead.set(0, 0);
    this.lookTarget.set(clamped.x, 0.35, clamped.z);
    this.applyTransform();
  }

  public resize(viewportWidthPx: number, viewportHeightPx: number): void {
    this.framing = computeCameraFraming(
      viewportWidthPx,
      viewportHeightPx,
      CAMERA_FOV_DEG,
      this.arena.tileSize,
    );
    this.camera.aspect = this.framing.aspect;
    this.camera.updateProjectionMatrix();
    this.applyTransform();
  }

  public update(
    playerPx: ArenaPx,
    moveVec: { readonly x: number; readonly y: number },
    deltaMs: number,
  ): void {
    const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));

    if (this.reducedMotion) {
      // Strictly critically-damped / direct tracking with zero overshoot or bob
      this.lookAhead.set(0, 0);
      const desired = this.computeDesiredTarget(playerPx, 0, 0);
      this.lookTarget.x = desired.x;
      this.lookTarget.z = desired.z;
      this.applyTransform();
      return;
    }

    const aheadAlpha = 1 - Math.exp(-LOOK_AHEAD_DAMPING * dtSec);
    const desiredAheadX = moveVec.x * LOOK_AHEAD_TILES;
    const desiredAheadZ = moveVec.y * LOOK_AHEAD_TILES;
    this.lookAhead.x += (desiredAheadX - this.lookAhead.x) * aheadAlpha;
    this.lookAhead.y += (desiredAheadZ - this.lookAhead.y) * aheadAlpha;

    const desired = this.computeDesiredTarget(playerPx, this.lookAhead.x, this.lookAhead.y);
    const followAlpha = 1 - Math.exp(-FOLLOW_DAMPING * dtSec);
    this.lookTarget.x += (desired.x - this.lookTarget.x) * followAlpha;
    this.lookTarget.z += (desired.z - this.lookTarget.z) * followAlpha;
    this.applyTransform();
  }

  private computeDesiredTarget(
    playerPx: ArenaPx,
    aheadX: number,
    aheadZ: number,
  ): { x: number; z: number } {
    const scenePos = worldPxToScene(playerPx, 0.35, this.arena.tileSize);
    const marginX = 4;
    const marginZ = 3.5;
    return {
      x: Math.min(
        this.arena.widthTiles - marginX,
        Math.max(marginX, scenePos.x + aheadX),
      ),
      z: Math.min(
        this.arena.heightTiles - marginZ,
        Math.max(marginZ, scenePos.z + 0.1 + aheadZ),
      ),
    };
  }

  private applyTransform(): void {
    const dy = Math.sin(this.framing.tiltRad) * this.framing.distance;
    const dz = Math.cos(this.framing.tiltRad) * this.framing.distance;
    this.camera.position.set(
      this.lookTarget.x,
      this.lookTarget.y + dy,
      this.lookTarget.z + dz,
    );
    this.camera.lookAt(this.lookTarget);
  }
}
