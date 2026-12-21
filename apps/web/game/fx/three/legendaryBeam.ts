import * as THREE from "three";
import { DEPOT_COLORS } from "../../render/palette";

const BEAM_DURATION_MS = 3200;
const BEAM_FADE_IN_MS = 180;
const BEAM_FADE_OUT_MS = 580;
const BEAM_HEIGHT = 11.5;

/**
 * Reusable sodium-gold vertical beacon + floor halo for legendary belt spawns.
 * Uses at most 2 draw calls while active and 0 draw calls when idle.
 */
export class LegendaryBeamEffect {
  private readonly scene: THREE.Scene;
  private readonly beamGeometry: THREE.CylinderGeometry;
  private readonly beamMaterial: THREE.MeshBasicMaterial;
  private readonly beamMesh: THREE.Mesh;

  private readonly haloGeometry: THREE.RingGeometry;
  private readonly haloMaterial: THREE.MeshBasicMaterial;
  private readonly haloMesh: THREE.Mesh;

  private elapsedMs = 0;
  private active = false;
  private reducedMotion = false;
  private disposed = false;

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    this.beamGeometry = new THREE.CylinderGeometry(0.18, 0.72, BEAM_HEIGHT, 16, 1, true);
    this.beamMaterial = new THREE.MeshBasicMaterial({
      color: DEPOT_COLORS.sodium,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      // Without this three.js draws back and front faces separately: two calls per mesh
      forceSinglePass: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.beamMesh = new THREE.Mesh(this.beamGeometry, this.beamMaterial);
    this.beamMesh.visible = false;
    this.beamMesh.frustumCulled = false;
    this.beamMesh.name = "fx-legendary-beam";

    this.haloGeometry = new THREE.RingGeometry(0.55, 1.05, 24);
    this.haloGeometry.rotateX(-Math.PI / 2);
    this.haloMaterial = new THREE.MeshBasicMaterial({
      color: DEPOT_COLORS.sodium,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      // Without this three.js draws back and front faces separately: two calls per mesh
      forceSinglePass: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.haloMesh = new THREE.Mesh(this.haloGeometry, this.haloMaterial);
    this.haloMesh.visible = false;
    this.haloMesh.frustumCulled = false;
    this.haloMesh.name = "fx-legendary-halo";

    this.scene.add(this.beamMesh);
    this.scene.add(this.haloMesh);
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  public trigger(sceneX: number, sceneZ: number): void {
    if (this.disposed) return;
    // A spawn during a running beam moves it at full brightness instead of blinking it
    this.elapsedMs = this.active ? BEAM_FADE_IN_MS : 0;
    this.active = true;

    this.beamMesh.position.set(sceneX, BEAM_HEIGHT * 0.5, sceneZ);
    this.beamMesh.scale.set(1, 1, 1);
    this.beamMesh.visible = true;

    this.haloMesh.position.set(sceneX, 0.08, sceneZ);
    this.haloMesh.scale.set(1, 1, 1);
    this.haloMesh.visible = true;

    this.applyVisuals();
  }

  public update(deltaMs: number): void {
    if (!this.active || this.disposed) return;
    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    this.elapsedMs += safeDelta;

    if (this.elapsedMs >= BEAM_DURATION_MS) {
      this.stop();
      return;
    }

    this.applyVisuals();
  }

  public stop(): void {
    this.active = false;
    this.elapsedMs = 0;
    this.beamMesh.visible = false;
    this.haloMesh.visible = false;
    this.beamMaterial.opacity = 0;
    this.haloMaterial.opacity = 0;
  }

  public getActiveDrawCallCount(): number {
    if (this.disposed || !this.active) return 0;
    let calls = 0;
    if (this.beamMesh.visible) calls += 1;
    if (this.haloMesh.visible) calls += 1;
    return calls;
  }

  public isActive(): boolean {
    return this.active;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.active = false;
    this.scene.remove(this.beamMesh);
    this.scene.remove(this.haloMesh);
    this.beamGeometry.dispose();
    this.beamMaterial.dispose();
    this.haloGeometry.dispose();
    this.haloMaterial.dispose();
  }

  private applyVisuals(): void {
    let envelope = 1;
    if (this.elapsedMs < BEAM_FADE_IN_MS) {
      envelope = this.elapsedMs / BEAM_FADE_IN_MS;
    } else if (this.elapsedMs > BEAM_DURATION_MS - BEAM_FADE_OUT_MS) {
      envelope = (BEAM_DURATION_MS - this.elapsedMs) / BEAM_FADE_OUT_MS;
    }
    envelope = Math.max(0, Math.min(1, envelope));

    // Gentle 0.75 Hz breath (strictly below 3 Hz safety cap); static under reduced motion.
    const breath = this.reducedMotion
      ? 1
      : 0.92 + 0.08 * Math.sin((this.elapsedMs / 1000) * Math.PI * 1.5);

    this.beamMaterial.opacity = 0.42 * envelope * breath;
    this.haloMaterial.opacity = 0.65 * envelope * breath;

    const haloScale = this.reducedMotion ? 1 : 0.95 + 0.14 * (1 - Math.exp(-this.elapsedMs / 240));
    this.haloMesh.scale.set(haloScale, 1, haloScale);
  }
}
