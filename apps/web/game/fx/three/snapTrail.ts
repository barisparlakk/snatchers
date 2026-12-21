import * as THREE from "three";
import { DEPOT_COLORS } from "../../render/palette";

export const SNAP_TRAIL_SEGMENTS = 16;
const SNAP_TRAIL_DURATION_MS = 460;

/**
 * Pooled single-InstancedMesh parabolic snap-back trail for tag recoveries.
 * 0 draw calls when idle, 1 draw call while animating. Never grows.
 */
export class SnapBackTrailEffect {
  public readonly capacity = SNAP_TRAIL_SEGMENTS;

  private readonly scene: THREE.Scene;
  private readonly geometry: THREE.OctahedronGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly mesh: THREE.InstancedMesh;

  private readonly startPos = new THREE.Vector3();
  private readonly endPos = new THREE.Vector3();
  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyMatrix = new THREE.Matrix4();

  private elapsedMs = 0;
  private active = false;
  private reducedMotion = false;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.geometry = new THREE.OctahedronGeometry(0.18, 0);
    this.material = new THREE.MeshBasicMaterial({
      color: DEPOT_COLORS.sodium,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.name = "fx-tag-snap-trail";

    this.scene.add(this.mesh);
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  public trigger(fromX: number, fromZ: number, toX: number, toZ: number): void {
    if (this.disposed) return;
    this.startPos.set(fromX, 0.95, fromZ);
    this.endPos.set(toX, 0.85, toZ);
    this.elapsedMs = 0;
    this.active = true;
    this.syncTrail();
  }

  public update(deltaMs: number): void {
    if (!this.active || this.disposed) return;
    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    this.elapsedMs += safeDelta;

    if (this.elapsedMs >= SNAP_TRAIL_DURATION_MS) {
      this.stop();
      return;
    }

    this.syncTrail();
  }

  public stop(): void {
    this.active = false;
    this.elapsedMs = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getActiveDrawCallCount(): number {
    return !this.disposed && this.mesh.visible && this.mesh.count > 0 ? 1 : 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private syncTrail(): void {
    const progress = Math.min(1, Math.max(0, this.elapsedMs / SNAP_TRAIL_DURATION_MS));
    const head = this.reducedMotion ? 1 : Math.min(1, progress * 1.45);
    const tail = this.reducedMotion ? 0 : Math.max(0, (progress - 0.25) / 0.75);
    const fade = 1 - progress * progress;

    this.material.opacity = Math.max(0, Math.min(0.92, fade * 0.92));

    const arcPeak = Math.min(3.2, 1.1 + this.startPos.distanceTo(this.endPos) * 0.16);
    let writeIdx = 0;

    for (let i = 0; i < this.capacity; i += 1) {
      const u = i / Math.max(1, this.capacity - 1);
      if (u < tail || u > head) continue;

      const x = this.startPos.x + (this.endPos.x - this.startPos.x) * u;
      const z = this.startPos.z + (this.endPos.z - this.startPos.z) * u;
      const baseY = this.startPos.y + (this.endPos.y - this.startPos.y) * u;
      const y = baseY + Math.sin(u * Math.PI) * arcPeak;

      const headFactor = 1 - Math.abs(head - u);
      const scale = Math.max(0.25, (0.45 + 0.75 * headFactor) * fade);

      this.dummyPos.set(x, y, z);
      this.dummyQuat.identity();
      this.dummyScale.setScalar(scale);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);

      this.mesh.setMatrixAt(writeIdx, this.dummyMatrix);
      writeIdx += 1;
    }

    this.mesh.count = writeIdx;
    this.mesh.visible = writeIdx > 0;
    if (writeIdx > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
