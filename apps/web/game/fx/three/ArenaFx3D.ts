import * as THREE from "three";
import { ARENA_CONTRACT } from "../../render/arenaData";
import { worldPxToScene, WORLD_PX_PER_UNIT } from "../../render3d/math";
import type { FxBus, GameFxEvent, WorldPointPx } from "../events";
import {
  CameraShakeProvider,
  MAX_CAMERA_SHAKE_PX,
  type CameraShakeOffset,
} from "./cameraShake";
import { CoinParticlePool, DEFAULT_COIN_POOL_CAPACITY } from "./coinPool";
import { LegendaryBeamEffect } from "./legendaryBeam";
import { SnapBackTrailEffect } from "./snapTrail";

export type PedestalPositionResolver = (seat: number) => readonly WorldPointPx[];

export interface ArenaFx3DOptions {
  readonly tileSizePx?: number;
  readonly coinPoolCapacity?: number;
  readonly reducedMotion?: boolean;
  readonly resolvePedestals?: PedestalPositionResolver;
}

function defaultResolvePedestals(seat: number): readonly WorldPointPx[] {
  const bases = ARENA_CONTRACT.bases;
  if (bases.length === 0) return [];
  const normalized = ((Math.trunc(seat) % bases.length) + bases.length) % bases.length;
  return bases[normalized].pedestals.map((pedestal) => pedestal.px);
}

/**
 * All 3D effects behind one object. Needs only a `THREE.Scene` and a `THREE.Camera`.
 *
 * Draw-call budget:
 * - Idle: 0 draw calls (all meshes hidden)
 * - Active peak: <= 4 draw calls (legendary beam + halo = 2, coin pool = 1, snap trail = 1)
 */
export class ArenaFx3D {
  public readonly legendaryBeam: LegendaryBeamEffect;
  public readonly coinPool: CoinParticlePool;
  public readonly snapTrail: SnapBackTrailEffect;
  public readonly cameraShake: CameraShakeProvider;

  private readonly camera: THREE.Camera;
  private readonly tileSizePx: number;
  private resolvePedestals: PedestalPositionResolver;
  private pedestalCursorBySeat = new Map<number, number>();
  private unsubscribeBus: (() => void) | null = null;
  private disposed = false;

  constructor(scene: THREE.Scene, camera: THREE.Camera, options: ArenaFx3DOptions = {}) {
    this.camera = camera;
    this.tileSizePx = options.tileSizePx ?? WORLD_PX_PER_UNIT;
    this.resolvePedestals = options.resolvePedestals ?? defaultResolvePedestals;

    const reducedMotion = options.reducedMotion ?? false;
    this.legendaryBeam = new LegendaryBeamEffect(scene);
    this.coinPool = new CoinParticlePool(scene, options.coinPoolCapacity ?? DEFAULT_COIN_POOL_CAPACITY);
    this.snapTrail = new SnapBackTrailEffect(scene);
    this.cameraShake = new CameraShakeProvider(reducedMotion);

    this.setReducedMotion(reducedMotion);
  }

  public setReducedMotion(reduced: boolean): void {
    this.legendaryBeam.setReducedMotion(reduced);
    this.coinPool.setReducedMotion(reduced);
    this.snapTrail.setReducedMotion(reduced);
    this.cameraShake.setReducedMotion(reduced);
  }

  public setPedestalResolver(resolver: PedestalPositionResolver): void {
    this.resolvePedestals = resolver;
  }

  public attachBus(bus: FxBus): () => void {
    this.unsubscribeBus?.();
    const unsub = bus.subscribe((event) => this.handleEvent(event));
    this.unsubscribeBus = unsub;
    return () => {
      if (this.unsubscribeBus === unsub) {
        this.unsubscribeBus = null;
      }
      unsub();
    };
  }

  public handleEvent(event: GameFxEvent): void {
    if (this.disposed) return;

    switch (event.type) {
      case "legendarySpawn": {
        const scenePos = worldPxToScene({ x: event.xPx, y: event.yPx }, 0, this.tileSizePx);
        this.legendaryBeam.trigger(scenePos.x, scenePos.z);
        this.cameraShake.trigger(MAX_CAMERA_SHAKE_PX, 300);
        break;
      }

      case "incomeTick": {
        if (event.amount <= 0) return;
        const pedestals =
          event.pedestalPositionsPx && event.pedestalPositionsPx.length > 0
            ? event.pedestalPositionsPx
            : this.resolvePedestals(event.seat);

        if (pedestals.length === 0) return;

        // Calm by design: one coin per named pedestal, or one or two for the whole seat,
        // so six full bases never put more than 36 small coins in the air.
        if (event.pedestalPositionsPx && event.pedestalPositionsPx.length > 0) {
          const cap = Math.min(pedestals.length, 6);
          for (let i = 0; i < cap; i += 1) {
            const p = worldPxToScene(pedestals[i], 0, this.tileSizePx);
            this.coinPool.spawn(p.x, p.z);
          }
        } else {
          const cursor = this.pedestalCursorBySeat.get(event.seat) ?? 0;
          const count = event.amount >= 25 ? 2 : 1;
          for (let i = 0; i < count; i += 1) {
            const ped = pedestals[(cursor + i) % pedestals.length];
            const p = worldPxToScene(ped, 0, this.tileSizePx);
            this.coinPool.spawn(p.x, p.z);
          }
          this.pedestalCursorBySeat.set(event.seat, (cursor + count) % pedestals.length);
        }
        break;
      }

      case "tagged": {
        const from = worldPxToScene({ x: event.xPx, y: event.yPx }, 0, this.tileSizePx);
        // No destination, no trail: never point players at a pedestal we made up
        if (event.returnToPx) {
          const to = worldPxToScene(event.returnToPx, 0, this.tileSizePx);
          this.snapTrail.trigger(from.x, from.z, to.x, to.z);
        }
        this.cameraShake.trigger(4.5, 220);
        break;
      }

      case "stealSuccess": {
        this.cameraShake.trigger(3.5, 200);
        break;
      }

      case "bell": {
        this.cameraShake.trigger(4, 240);
        break;
      }

      default:
        break;
    }
  }

  public update(deltaMs: number): void {
    if (this.disposed) return;
    this.legendaryBeam.update(deltaMs);
    this.coinPool.update(deltaMs);
    this.snapTrail.update(deltaMs);
    this.cameraShake.update(deltaMs);
  }

  public getCameraShakeOffset(
    viewportHeightPx = 800,
    referenceDistance = 24.5,
  ): CameraShakeOffset {
    return this.cameraShake.getOffset(this.camera, viewportHeightPx, referenceDistance);
  }

  /**
   * Returns active draw calls contributed by this 3D FX layer (0 when idle, <= 4 max).
   */
  public getActiveDrawCallCount(): number {
    if (this.disposed) return 0;
    return (
      this.legendaryBeam.getActiveDrawCallCount() +
      this.coinPool.getActiveDrawCallCount() +
      this.snapTrail.getActiveDrawCallCount()
    );
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeBus?.();
    this.unsubscribeBus = null;
    this.legendaryBeam.dispose();
    this.coinPool.dispose();
    this.snapTrail.dispose();
    this.cameraShake.reset();
    this.pedestalCursorBySeat.clear();
  }
}
