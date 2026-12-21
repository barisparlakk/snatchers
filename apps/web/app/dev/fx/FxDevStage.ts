import * as THREE from "three";
import type { FxBus, GameFxEvent, WorldPointPx, WorldProjector } from "@/game/fx";
import { HitStopController } from "@/game/fx";
import { ArenaFx3D, createWorldProjector } from "@/game/fx/three";
import { BASE_PALETTE, DEPOT_COLORS } from "@/game/render/palette";
import { worldPxToScene } from "@/game/render3d/math";

export interface FxStageStats {
  /** Draw calls the effects really cost, read from the renderer. */
  readonly fxDrawCalls: number;
  readonly peakFxDrawCalls: number;
  readonly activeCoins: number;
}

export const STAGE_CENTER_PX: WorldPointPx = { x: 960, y: 640 };
const SEATS = 6;
const PEDESTALS_PER_SEAT = 6;

/** Six crews of six pedestals around the belt: the full 36 the game can have. */
export const STAGE_PEDESTALS: readonly (readonly WorldPointPx[])[] = Array.from(
  { length: SEATS },
  (_, seat) => {
    const column = (seat % 3) - 1;
    const side = seat < 3 ? -1 : 1;
    return Array.from({ length: PEDESTALS_PER_SEAT }, (_, slot) => ({
      x: STAGE_CENTER_PX.x + column * 176 + ((slot % 3) - 1) * 44,
      y: STAGE_CENTER_PX.y + side * (72 + Math.floor(slot / 3) * 44),
    }));
  },
);

const CAMERA_HEIGHT = 12.4;
const CAMERA_BACK = 9.6;
const CAMERA_DISTANCE = Math.hypot(CAMERA_HEIGHT, CAMERA_BACK);
const SLAT_COUNT = 16;
const SLAT_GAP = 1.1;

/** Small depot yard to look at the 3D effects without the full arena. */
export class FxDevStage {
  public readonly project: WorldProjector;

  private readonly container: HTMLElement;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.5, 140);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly fx3d: ArenaFx3D;
  private readonly hitStop: HitStopController;
  private readonly onStats: (stats: FxStageStats) => void;

  private readonly disposables: { dispose: () => void }[] = [];
  private readonly center = worldPxToScene(STAGE_CENTER_PX);
  private readonly slats: THREE.Mesh[] = [];
  private readonly thief: THREE.Mesh;
  private readonly unsubscribers: (() => void)[] = [];
  private readonly resizeObserver: ResizeObserver;

  private width = 1;
  private height = 1;
  private rafId = 0;
  private lastFrameMs = performance.now();
  private lastStatsMs = 0;
  private visualMs = 0;
  private idleDrawCalls = 0;
  private peakFxDrawCalls = 0;

  constructor(
    container: HTMLElement,
    bus: FxBus,
    options: {
      readonly reducedMotion: boolean;
      readonly onStats: (stats: FxStageStats) => void;
    },
  ) {
    this.container = container;
    this.onStats = options.onStats;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.domElement.style.cssText = "display:block;width:100%;height:100%";
    container.appendChild(this.renderer.domElement);

    this.buildYard();

    const thiefGeometry = new THREE.ConeGeometry(0.4, 1.2, 6);
    const thiefMaterial = new THREE.MeshBasicMaterial({ color: DEPOT_COLORS.alarm });
    this.disposables.push(thiefGeometry, thiefMaterial);
    this.thief = new THREE.Mesh(thiefGeometry, thiefMaterial);
    this.thief.visible = false;
    this.thief.frustumCulled = false;
    this.scene.add(this.thief);

    this.hitStop = new HitStopController(options.reducedMotion);
    this.fx3d = new ArenaFx3D(this.scene, this.camera, {
      reducedMotion: options.reducedMotion,
      resolvePedestals: (seat) => STAGE_PEDESTALS[seat] ?? [],
    });
    this.unsubscribers.push(this.fx3d.attachBus(bus), bus.subscribe(this.handleEvent));

    this.project = createWorldProjector(this.camera, () => ({
      width: this.width,
      height: this.height,
    }));

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  public setReducedMotion(reduced: boolean): void {
    this.fx3d.setReducedMotion(reduced);
    this.hitStop.setReducedMotion(reduced);
  }

  public dispose(): void {
    window.cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.fx3d.dispose();
    for (const item of this.disposables) item.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  private readonly handleEvent = (event: GameFxEvent): void => {
    if (event.type === "tagged") {
      this.hitStop.trigger();
    } else if (event.type === "robbed") {
      const at = worldPxToScene(event.thiefPosPx, 0.7);
      this.thief.position.set(at.x, at.y, at.z);
      this.thief.visible = true;
    } else if (event.type === "robberyEnded" || event.type === "bell") {
      this.thief.visible = false;
    }
  };

  private readonly tick = (nowMs: number): void => {
    const rawDeltaMs = Math.min(100, Math.max(0, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;

    const { renderDeltaMs } = this.hitStop.step(rawDeltaMs);
    this.visualMs += renderDeltaMs;
    const scroll = ((this.visualMs / 1000) * 1.6) % SLAT_GAP;
    this.slats.forEach((slat, i) => {
      slat.position.x = this.center.x + (i - SLAT_COUNT / 2) * SLAT_GAP + scroll;
    });

    this.fx3d.update(renderDeltaMs);

    this.camera.position.set(
      this.center.x,
      CAMERA_HEIGHT,
      this.center.z + CAMERA_BACK,
    );
    this.camera.lookAt(this.center.x, 0, this.center.z);
    const shake = this.fx3d.getCameraShakeOffset(this.height, CAMERA_DISTANCE);
    this.camera.position.x += shake.worldX;
    this.camera.position.y += shake.worldY;
    this.camera.position.z += shake.worldZ;

    this.renderer.render(this.scene, this.camera);
    this.measure(nowMs);
    this.rafId = window.requestAnimationFrame(this.tick);
  };

  /** Effect cost = this frame's calls minus the same scene with no effect running. */
  private measure(nowMs: number): void {
    const calls = this.renderer.info.render.calls - (this.thief.visible ? 1 : 0);
    const expected = this.fx3d.getActiveDrawCallCount();
    if (expected === 0) this.idleDrawCalls = calls;
    const fxDrawCalls = Math.max(0, calls - this.idleDrawCalls);
    this.peakFxDrawCalls = Math.max(this.peakFxDrawCalls, fxDrawCalls);

    if (nowMs - this.lastStatsMs < 120) return;
    this.lastStatsMs = nowMs;
    this.onStats({
      fxDrawCalls,
      peakFxDrawCalls: this.peakFxDrawCalls,
      activeCoins: this.fx3d.coinPool.getActiveCount(),
    });
  }

  private resize(): void {
    this.width = Math.max(1, this.container.clientWidth);
    this.height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(this.width, this.height, false);
  }

  private buildYard(): void {
    const { x, z } = this.center;
    this.scene.background = new THREE.Color(DEPOT_COLORS.ink);

    const lamp = new THREE.DirectionalLight(DEPOT_COLORS.sodium, 1.3);
    lamp.position.set(x + 6, 16, z + 5);
    lamp.target.position.set(x, 0, z);
    this.scene.add(new THREE.AmbientLight(0x9ea3d1, 1.1), lamp, lamp.target);

    const addBox = (w: number, h: number, d: number, y: number, dz: number, color: number) => {
      const geometry = new THREE.BoxGeometry(w, h, d);
      const material = new THREE.MeshStandardMaterial({ color, roughness: 0.85 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z + dz);
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      this.disposables.push(geometry, material);
    };
    addBox(60, 0.1, 40, -0.05, 0, DEPOT_COLORS.asphalt);
    addBox(18, 0.2, 1.7, 0.1, 0, DEPOT_COLORS.ink);
    addBox(18, 0.28, 0.1, 0.14, -0.9, DEPOT_COLORS.sodium);
    addBox(18, 0.28, 0.1, 0.14, 0.9, DEPOT_COLORS.sodium);

    const slatGeometry = new THREE.BoxGeometry(0.14, 0.04, 1.5);
    const slatMaterial = new THREE.MeshBasicMaterial({ color: DEPOT_COLORS.yardLine });
    this.disposables.push(slatGeometry, slatMaterial);
    for (let i = 0; i < SLAT_COUNT; i += 1) {
      const slat = new THREE.Mesh(slatGeometry, slatMaterial);
      slat.position.set(x, 0.22, z);
      slat.frustumCulled = false;
      this.slats.push(slat);
      this.scene.add(slat);
    }

    const count = SEATS * PEDESTALS_PER_SEAT;
    const pedestalGeometry = new THREE.CylinderGeometry(0.42, 0.5, 0.5, 14);
    const pedestalMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7 });
    const pedestals = new THREE.InstancedMesh(pedestalGeometry, pedestalMaterial, count);
    pedestals.frustumCulled = false;
    const matrix = new THREE.Matrix4();
    const color = new THREE.Color();
    STAGE_PEDESTALS.forEach((seatPedestals, seat) => {
      seatPedestals.forEach((pedestal, slot) => {
        const at = worldPxToScene(pedestal, 0.25);
        const index = seat * PEDESTALS_PER_SEAT + slot;
        pedestals.setMatrixAt(index, matrix.makeTranslation(at.x, at.y, at.z));
        pedestals.setColorAt(index, color.set(BASE_PALETTE[seat].fill));
      });
    });
    this.scene.add(pedestals);
    this.disposables.push(pedestalGeometry, pedestalMaterial, pedestals);
  }
}

