import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { ARENA_CONTRACT } from "../../render/arenaData";
import { worldPxToScene } from "../../render3d/math";
import { createFxBus } from "../events";
import { ArenaFx3D } from "./ArenaFx3D";
import { CameraShakeProvider, MAX_CAMERA_SHAKE_PX } from "./cameraShake";
import { CoinParticlePool, DEFAULT_COIN_POOL_CAPACITY } from "./coinPool";
import { createWorldProjector } from "./projector";

describe("ArenaFx3D", () => {
  it("uses 0 draw calls when idle and at most 4 draw calls when all 3D effects run at once", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 16 / 10, 0.5, 180);
    camera.position.set(30, 20, 34);
    camera.lookAt(30, 0, 20);

    const bus = createFxBus();
    const fx = new ArenaFx3D(scene, camera);
    fx.attachBus(bus);

    expect(fx.getActiveDrawCallCount()).toBe(0);

    // Fire every 3D effect simultaneously
    bus.emit({ type: "legendarySpawn", xPx: 960, yPx: 640, speciesName: "Quackazoid" });
    bus.emit({ type: "incomeTick", seat: 0, amount: 30 });
    bus.emit({
      type: "tagged",
      role: "tagger",
      xPx: 1020,
      yPx: 640,
      returnToPx: { x: 640, y: 480 },
    });

    const peakDrawCalls = fx.getActiveDrawCallCount();
    expect(peakDrawCalls).toBeGreaterThan(0);
    expect(peakDrawCalls).toBeLessThanOrEqual(4);

    // three.js draws transparent double-sided materials twice unless told otherwise
    for (const child of scene.children) {
      const material = (child as THREE.Mesh).material as THREE.Material;
      const drawnTwice =
        material.transparent && material.side === THREE.DoubleSide && !material.forceSinglePass;
      expect(drawnTwice).toBe(false);
    }

    // Advance well past all durations -> draw calls return to 0
    for (let i = 0; i < 40; i += 1) {
      fx.update(100);
    }
    expect(fx.getActiveDrawCallCount()).toBe(0);

    fx.dispose();
  });

  it("removes every mesh from the scene and stops reacting to bus events on dispose", () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 16 / 10, 0.5, 180);
    const bus = createFxBus();

    const fx = new ArenaFx3D(scene, camera);
    fx.attachBus(bus);
    expect(scene.children.length).toBeGreaterThan(0);

    const freed = vi.fn();
    const expected = new Set<object>();
    for (const child of [...scene.children] as THREE.Mesh[]) {
      const resources = [child.geometry, child.material as THREE.Material];
      for (const resource of resources) {
        expected.add(resource);
        resource.addEventListener("dispose", () => freed(resource));
      }
      if (child instanceof THREE.InstancedMesh) {
        expected.add(child);
        child.addEventListener("dispose", () => freed(child));
      }
    }

    fx.dispose();
    expect(new Set(freed.mock.calls.map(([resource]) => resource))).toEqual(expected);
    expect(fx.isDisposed()).toBe(true);
    expect(scene.children.length).toBe(0);
    expect(bus.listenerCount).toBe(0);

    bus.emit({ type: "legendarySpawn", xPx: 960, yPx: 640, speciesName: "Glimp" });
    expect(fx.getActiveDrawCallCount()).toBe(0);
  });

  it("pops coins from the seat's real pedestals in the arena", () => {
    const scene = new THREE.Scene();
    const fx = new ArenaFx3D(scene, new THREE.PerspectiveCamera());
    fx.handleEvent({ type: "incomeTick", seat: 3, amount: 10 });

    const coins = scene.getObjectByName("fx-income-coin-pool") as THREE.InstancedMesh;
    const matrix = new THREE.Matrix4();
    coins.getMatrixAt(0, matrix);
    const coin = new THREE.Vector3().setFromMatrixPosition(matrix);
    const pedestal = worldPxToScene(ARENA_CONTRACT.bases[3].pedestals[0].px);
    expect(Math.hypot(coin.x - pedestal.x, coin.z - pedestal.z)).toBeLessThan(0.2);
    fx.dispose();
  });

  it("draws no snap-back trail when the pedestal is unknown", () => {
    const fx = new ArenaFx3D(new THREE.Scene(), new THREE.PerspectiveCamera());
    fx.handleEvent({ type: "tagged", role: "tagger", xPx: 500, yPx: 500 });
    expect(fx.snapTrail.isActive()).toBe(false);
    fx.dispose();
  });

  it("does not blink a running beam when another legendary spawns", () => {
    const scene = new THREE.Scene();
    const fx = new ArenaFx3D(scene, new THREE.PerspectiveCamera());
    const spawn = { type: "legendarySpawn", xPx: 900, yPx: 600, speciesName: "Glimp" } as const;
    fx.handleEvent(spawn);
    fx.update(1000);
    fx.handleEvent(spawn);
    const beam = scene.getObjectByName("fx-legendary-beam") as THREE.Mesh;
    expect((beam.material as THREE.Material).opacity).toBeGreaterThan(0.3);
    fx.dispose();
  });
});

describe("createWorldProjector", () => {
  const viewport = { width: 1000, height: 600 };
  const camera = new THREE.PerspectiveCamera(38, 1000 / 600, 0.5, 180);
  camera.position.set(30, 20, 34);
  camera.lookAt(30, 0, 20);
  const project = createWorldProjector(camera, () => viewport, 32);

  it("puts the look target in the middle and off-screen points on the right side", () => {
    const middle = project(30 * 32, 20 * 32);
    expect(middle.onScreen).toBe(true);
    expect(Math.abs(middle.x - 500)).toBeLessThan(1);

    const right = project(80 * 32, 20 * 32);
    expect(right.onScreen).toBe(false);
    expect(right.x).toBeGreaterThan(viewport.width);
  });

  it("still points down for a thief behind the camera", () => {
    const behind = project(30 * 32, 90 * 32);
    expect(behind.onScreen).toBe(false);
    expect(behind.y).toBeGreaterThan(viewport.height / 2);
  });
});

describe("CoinParticlePool", () => {
  it("never grows beyond fixed capacity under heavy 36-pedestal spam and returns to 0 draw calls when idle", () => {
    const scene = new THREE.Scene();
    const pool = new CoinParticlePool(scene, DEFAULT_COIN_POOL_CAPACITY);

    expect(pool.getPoolLength()).toBe(DEFAULT_COIN_POOL_CAPACITY);
    expect(pool.getMeshCapacity()).toBe(DEFAULT_COIN_POOL_CAPACITY);
    expect(pool.getActiveDrawCallCount()).toBe(0);

    // Spam 500 coins (far above capacity) across multiple ticks
    for (let i = 0; i < 500; i += 1) {
      pool.spawn(10 + (i % 36) * 0.5, 15 + Math.floor(i / 36) * 0.5);
      if (i % 25 === 0) {
        pool.update(16);
      }
    }

    expect(pool.getPoolLength()).toBe(DEFAULT_COIN_POOL_CAPACITY);
    expect(pool.getMeshCapacity()).toBe(DEFAULT_COIN_POOL_CAPACITY);
    expect(pool.getActiveCount()).toBeLessThanOrEqual(DEFAULT_COIN_POOL_CAPACITY);
    expect(pool.getActiveDrawCallCount()).toBe(1);

    // Expire all coins
    pool.update(1200);
    expect(pool.getActiveCount()).toBe(0);
    expect(pool.getActiveDrawCallCount()).toBe(0);

    pool.dispose();
    expect(scene.children.length).toBe(0);
  });
});

describe("CameraShakeProvider", () => {
  it("caps shake magnitude at 6 px equivalent and decays completely within 300 ms", () => {
    const camera = new THREE.PerspectiveCamera(38, 16 / 10, 0.5, 180);
    camera.position.set(0, 15, 15);
    camera.lookAt(0, 0, 0);

    const shake = new CameraShakeProvider(false);
    // Requesting excessive intensity and duration must still clamp to <= 6 px and <= 300 ms
    shake.trigger(99, 1000);
    expect(shake.isActive()).toBe(true);

    let maxSeenPx = 0;
    for (let ms = 0; ms < 300; ms += 15) {
      const offset = shake.getOffset(camera, 800, 24.5);
      const mag = Math.hypot(offset.pxX, offset.pxY);
      expect(mag).toBeLessThanOrEqual(MAX_CAMERA_SHAKE_PX + 1e-6);
      maxSeenPx = Math.max(maxSeenPx, mag);
      shake.update(15);
    }

    expect(maxSeenPx).toBeGreaterThan(0);
    expect(shake.isActive()).toBe(false);

    const after = shake.getOffset(camera, 800, 24.5);
    expect(after.active).toBe(false);
    expect(after.pxX).toBe(0);
    expect(after.pxY).toBe(0);
    expect(after.worldX).toBe(0);
    expect(after.worldY).toBe(0);
    expect(after.worldZ).toBe(0);
  });

  it("produces zero shake under reduced motion", () => {
    const camera = new THREE.PerspectiveCamera(38, 16 / 10, 0.5, 180);
    const shake = new CameraShakeProvider(true);
    shake.trigger(6, 300);

    expect(shake.isActive()).toBe(false);
    const offset = shake.getOffset(camera, 800, 24.5);
    expect(offset.active).toBe(false);
    expect(offset.pxX).toBe(0);
    expect(offset.pxY).toBe(0);
  });
});
