import * as THREE from "three";
import { DEPOT_COLORS } from "../../render/palette";

export const DEFAULT_COIN_POOL_CAPACITY = 72;

interface CoinParticle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rotY: number;
  spin: number;
  ageMs: number;
  maxAgeMs: number;
}

/**
 * Pooled single-InstancedMesh coin particle effect for pedestal income ticks.
 * Fixed capacity: never allocates or grows at runtime.
 * 0 draw calls when idle, 1 draw call when one or more coins are active.
 */
export class CoinParticlePool {
  public readonly capacity: number;

  private readonly scene: THREE.Scene;
  private readonly geometry: THREE.CylinderGeometry;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly mesh: THREE.InstancedMesh;
  private readonly particles: CoinParticle[];

  private readonly dummyPos = new THREE.Vector3();
  private readonly dummyQuat = new THREE.Quaternion();
  private readonly dummyScale = new THREE.Vector3();
  private readonly dummyEuler = new THREE.Euler();
  private readonly dummyMatrix = new THREE.Matrix4();

  private activeCount = 0;
  private spawnCounter = 0;
  private reducedMotion = false;
  private disposed = false;

  constructor(scene: THREE.Scene, capacity: number = DEFAULT_COIN_POOL_CAPACITY) {
    this.scene = scene;
    this.capacity = Math.max(1, Math.trunc(capacity));

    this.geometry = new THREE.CylinderGeometry(0.16, 0.16, 0.055, 10);
    // Orient coin face vertically so spin is visible from the 55-deg diorama camera
    this.geometry.rotateX(Math.PI / 2);

    this.material = new THREE.MeshStandardMaterial({
      color: DEPOT_COLORS.sodium,
      emissive: 0x7c4a03,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.6,
    });

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.name = "fx-income-coin-pool";

    this.particles = Array.from({ length: this.capacity }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rotY: 0,
      spin: 0,
      ageMs: 0,
      maxAgeMs: 700,
    }));

    this.scene.add(this.mesh);
  }

  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  /**
   * Spawns a small, calm coin from a pedestal position.
   * Never grows the underlying particle array or InstancedMesh capacity.
   */
  public spawn(sceneX: number, sceneZ: number, startY = 0.72): boolean {
    if (this.disposed) return false;

    const slot = this.acquireSlot();
    if (!slot) return false;

    this.spawnCounter += 1;
    // Deterministic slight radial jitter so stacked pedestal ticks read cleanly without chaos
    const angle = (this.spawnCounter * 2.399963) % (Math.PI * 2);
    const jitter = 0.14;

    slot.active = true;
    slot.x = sceneX + Math.cos(angle) * jitter;
    slot.y = startY;
    slot.z = sceneZ + Math.sin(angle) * jitter;
    slot.vx = Math.cos(angle) * (this.reducedMotion ? 0 : 0.22);
    slot.vy = this.reducedMotion ? 0.55 : 1.55;
    slot.vz = Math.sin(angle) * (this.reducedMotion ? 0 : 0.22);
    slot.rotY = angle;
    slot.spin = this.reducedMotion ? 0 : 5.2;
    slot.ageMs = 0;
    slot.maxAgeMs = this.reducedMotion ? 480 : 740;

    this.syncInstances();
    return true;
  }

  public update(deltaMs: number): void {
    if (this.disposed || this.activeCount === 0) return;

    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : 0;
    const dtSec = safeDelta / 1000;

    for (let i = 0; i < this.capacity; i += 1) {
      const p = this.particles[i];
      if (!p.active) continue;

      p.ageMs += safeDelta;
      if (p.ageMs >= p.maxAgeMs) {
        p.active = false;
        continue;
      }

      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.z += p.vz * dtSec;
      if (!this.reducedMotion) {
        p.vy -= 1.35 * dtSec;
        p.rotY += p.spin * dtSec;
      }
    }

    this.syncInstances();
  }

  public clear(): void {
    for (let i = 0; i < this.capacity; i += 1) {
      this.particles[i].active = false;
    }
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public getPoolLength(): number {
    return this.particles.length;
  }

  public getMeshCapacity(): number {
    return this.mesh.instanceMatrix.count;
  }

  public getActiveDrawCallCount(): number {
    return !this.disposed && this.mesh.visible && this.mesh.count > 0 ? 1 : 0;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private acquireSlot(): CoinParticle | null {
    let oldestSlot: CoinParticle | null = null;
    let oldestAge = -1;

    for (let i = 0; i < this.capacity; i += 1) {
      const p = this.particles[i];
      if (!p.active) {
        return p;
      }
      if (p.ageMs > oldestAge) {
        oldestAge = p.ageMs;
        oldestSlot = p;
      }
    }

    // Recycle oldest active particle so pool never grows beyond capacity
    return oldestSlot;
  }

  private syncInstances(): void {
    let writeIdx = 0;

    for (let i = 0; i < this.capacity; i += 1) {
      const p = this.particles[i];
      if (!p.active) continue;

      const t = Math.min(1, Math.max(0, p.ageMs / p.maxAgeMs));
      // Pop in swiftly, shrink out over last 35% of life
      const scale = t < 0.15 ? 0.6 + (t / 0.15) * 0.4 : t > 0.65 ? Math.max(0.01, (1 - t) / 0.35) : 1;

      this.dummyPos.set(p.x, p.y, p.z);
      this.dummyEuler.set(0, p.rotY, 0);
      this.dummyQuat.setFromEuler(this.dummyEuler);
      this.dummyScale.setScalar(scale);
      this.dummyMatrix.compose(this.dummyPos, this.dummyQuat, this.dummyScale);

      this.mesh.setMatrixAt(writeIdx, this.dummyMatrix);
      writeIdx += 1;
    }

    this.activeCount = writeIdx;
    this.mesh.count = writeIdx;
    this.mesh.visible = writeIdx > 0;
    if (writeIdx > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }
}
