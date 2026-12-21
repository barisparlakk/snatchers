import * as THREE from "three";

export const MAX_CAMERA_SHAKE_PX = 6;
export const DEFAULT_CAMERA_SHAKE_DURATION_MS = 300;

export interface CameraShakeOffset {
  /** Screen-space equivalent horizontal offset in CSS pixels (clamped to <= 6 px). */
  readonly pxX: number;
  /** Screen-space equivalent vertical offset in CSS pixels (clamped to <= 6 px). */
  readonly pxY: number;
  /** World-space camera offset vector derived from the camera's right and up axes. */
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly active: boolean;
}

const ZERO_OFFSET: CameraShakeOffset = Object.freeze({
  pxX: 0,
  pxY: 0,
  worldX: 0,
  worldY: 0,
  worldZ: 0,
  active: false,
});

/**
 * Converts a CSS pixel offset into world units at `distance` from a perspective or orthographic camera.
 */
export function pixelsToWorldUnits(
  px: number,
  camera: THREE.Camera,
  distance: number,
  viewportHeightPx: number,
): number {
  if (!Number.isFinite(px) || px === 0) return 0;
  const safeHeight = Number.isFinite(viewportHeightPx) && viewportHeightPx > 0 ? viewportHeightPx : 800;

  if (camera instanceof THREE.PerspectiveCamera) {
    const safeDist = Number.isFinite(distance) && distance > 0 ? distance : 24;
    const fovRad = (camera.fov * Math.PI) / 180;
    const visibleWorldHeight = 2 * safeDist * Math.tan(fovRad / 2);
    return (px / safeHeight) * visibleWorldHeight;
  }

  if (camera instanceof THREE.OrthographicCamera) {
    const visibleWorldHeight = Math.abs(camera.top - camera.bottom) / Math.max(0.01, camera.zoom);
    return (px / safeHeight) * visibleWorldHeight;
  }

  return px / 32;
}

/**
 * Decaying camera shake offset provider.
 * Maximum amplitude is strictly capped at 6 CSS px equivalent over 300 ms.
 * Does not mutate the camera directly; callers add the returned offset before rendering.
 */
export class CameraShakeProvider {
  private elapsedMs = 0;
  private durationMs = DEFAULT_CAMERA_SHAKE_DURATION_MS;
  private amplitudePx = 0;
  private phaseSeed = 0;
  private reducedMotion: boolean;

  private readonly rightAxis = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3();

  constructor(reducedMotion = false) {
    this.reducedMotion = reducedMotion;
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.reset();
    }
  }

  public trigger(
    intensityPx: number = MAX_CAMERA_SHAKE_PX,
    durationMs: number = DEFAULT_CAMERA_SHAKE_DURATION_MS,
  ): void {
    if (this.reducedMotion) return;
    if (!Number.isFinite(intensityPx) || intensityPx <= 0) return;

    const clampedAmp = Math.min(MAX_CAMERA_SHAKE_PX, Math.max(0, intensityPx));
    const clampedDur = Math.min(
      DEFAULT_CAMERA_SHAKE_DURATION_MS,
      Math.max(40, Number.isFinite(durationMs) ? durationMs : DEFAULT_CAMERA_SHAKE_DURATION_MS),
    );

    // Keep stronger active shake if one is already running
    const currentRemaining = this.getRemainingFraction();
    if (clampedAmp >= this.amplitudePx * currentRemaining) {
      this.amplitudePx = clampedAmp;
      this.durationMs = clampedDur;
      this.elapsedMs = 0;
      this.phaseSeed += 1.6180339;
    }
  }

  public reset(): void {
    this.elapsedMs = 0;
    this.amplitudePx = 0;
  }

  public isActive(): boolean {
    return !this.reducedMotion && this.amplitudePx > 0 && this.elapsedMs < this.durationMs;
  }

  public update(deltaMs: number): void {
    if (!this.isActive()) return;
    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    this.elapsedMs += safeDelta;
    if (this.elapsedMs >= this.durationMs) {
      this.reset();
    }
  }

  public getPixelOffset(): { readonly pxX: number; readonly pxY: number; readonly active: boolean } {
    if (!this.isActive()) {
      return { pxX: 0, pxY: 0, active: false };
    }

    const progress = Math.min(1, Math.max(0, this.elapsedMs / this.durationMs));
    // Smooth quadratic decay from 1 -> 0 over durationMs
    const envelope = (1 - progress) * (1 - progress);
    const mag = Math.min(MAX_CAMERA_SHAKE_PX, this.amplitudePx * envelope);

    // High-frequency damped oscillation (two incommensurate sinusoids) clamped within mag radius
    const t = this.elapsedMs / 1000;
    const rawX = Math.sin(t * 62 + this.phaseSeed * 3.1);
    const rawY = Math.cos(t * 74 + this.phaseSeed * 5.7) * 0.85;
    const len = Math.hypot(rawX, rawY);
    const normScale = len > 1 ? 1 / len : 1;

    return {
      pxX: rawX * normScale * mag,
      pxY: rawY * normScale * mag,
      active: true,
    };
  }

  public getOffset(
    camera: THREE.Camera,
    viewportHeightPx = 800,
    referenceDistance = 24.5,
  ): CameraShakeOffset {
    const px = this.getPixelOffset();
    if (!px.active) {
      return ZERO_OFFSET;
    }

    const worldRight = pixelsToWorldUnits(px.pxX, camera, referenceDistance, viewportHeightPx);
    const worldUp = pixelsToWorldUnits(px.pxY, camera, referenceDistance, viewportHeightPx);

    camera.updateMatrixWorld();
    this.rightAxis.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    this.upAxis.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

    return {
      pxX: px.pxX,
      pxY: px.pxY,
      worldX: this.rightAxis.x * worldRight + this.upAxis.x * worldUp,
      worldY: this.rightAxis.y * worldRight + this.upAxis.y * worldUp,
      worldZ: this.rightAxis.z * worldRight + this.upAxis.z * worldUp,
      active: true,
    };
  }

  private getRemainingFraction(): number {
    if (this.durationMs <= 0 || this.elapsedMs >= this.durationMs) return 0;
    return 1 - this.elapsedMs / this.durationMs;
  }
}
