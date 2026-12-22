import * as THREE from "three";
import {
  CSS2DObject,
  CSS2DRenderer,
} from "three/examples/jsm/renderers/CSS2DRenderer.js";
import { InputState } from "../input/inputState";
import { isTypingTarget, shouldPreventDefaultKey } from "../input/keymap";
import { LocalMovementController } from "../physics/localMovement";
import type { BaseAccessState, MoveRejectReason } from "../physics/types";
import { ARENA_CONTRACT, assertArenaMatchesSharedConfig } from "../render/arenaData";
import { MockPlayerSimulation } from "../render/mockSimulation";
import type {
  ArenaContract,
  ArenaPx,
  BaseRenderState,
  CreatureRenderState,
  PlayerRenderState,
} from "../render/types";
import { HitStopController } from "../fx/hitStop";
import type { WorldProjector } from "../fx/arrowMath";
import type { FxBus } from "../fx/events";
import { ArenaFx3D, createWorldProjector } from "../fx/three";
import { Creature3DManager } from "./creatures";
import {
  getPlazaCenterPx,
  resolveBaseLockStates,
  resolveLocalPlayer,
  resolvePlayersWithLocal,
  stepFreeCameraPan,
} from "./liveCamera";
import { worldPxToScene } from "./math";
import {
  computeVisibleTagIds,
  type TagKind,
  type TagVisibilityCandidate,
} from "./tags";
import { buildBases, type BasesHandle } from "./world/bases";
import { buildBelt, type BeltHandle } from "./world/belt";
import { CameraRig } from "./world/camera";
import { buildFloor } from "./world/floor";
import { buildLamps } from "./world/lamps";
import { buildLighting, configureRendererOutput } from "./world/lighting";
import { Player3DManager } from "./world/players";
import { buildProps } from "./world/props";
import { ResourceBag } from "./world/resources";
import { buildWalls } from "./world/walls";

export type Arena3DMode = "diorama" | "live";
export type Arena3DQuality = "high" | "low";

export interface Arena3DStats {
  readonly fps: number;
  readonly calls: number;
  readonly triangles: number;
  readonly quality: Arena3DQuality;
  readonly dpr: number;
  readonly shadowsEnabled: boolean;
  readonly playerPx: { readonly x: number; readonly y: number };
  readonly blockedReason: MoveRejectReason | null;
  readonly carrying?: boolean;
}

export interface Arena3DOptions {
  readonly mode: Arena3DMode;
  readonly quality: Arena3DQuality;
  readonly arena?: ArenaContract;
  readonly onStats?: (stats: Arena3DStats) => void;
}

declare global {
  interface Window {
    __ARENA3D_STATS__?: Arena3DStats;
  }
}

const LOCKED_BASE_INDEX = 1;
const LOCAL_BASE_INDEX = 0;
const WANDERING_BASE_INDICES = new Set([2, 3, 5]);
// Spawn in the open plaza south of Base 0 / Base 1 and north of the conveyor belt
// so both lockups and the unloading line frame cleanly at 1280x800.
const LOCAL_SPAWN_PX = { x: 704, y: 496 } as const;
const ZERO_MOVE_VEC = { x: 0, y: 0 } as const;

/**
 * Composes the night-depot Three.js 3D arena from modular world builders.
 * - `"diorama"` mode runs the self-contained demo (local Vex + wandering rivals,
 *   base 1 locked countdown, showcase pedestal & belt creatures).
 * - `"live"` mode renders only externally supplied players/bases via `setPlayers`,
 *   `setLocalPlayerId`, and `setBases`, with free WASD/arrow camera pan when no
 *   local player is active.
 */
export class Arena3DController {
  private readonly container: HTMLElement;
  private readonly arena: ArenaContract;
  private readonly mode: Arena3DMode;
  private readonly quality: Arena3DQuality;
  private readonly onStats?: (stats: Arena3DStats) => void;

  private readonly scene: THREE.Scene;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;
  private readonly resources = new ResourceBag();
  private readonly cameraRig: CameraRig;
  private readonly basesHandle: BasesHandle;
  private readonly beltHandle: BeltHandle;
  private readonly playerManager: Player3DManager;
  private readonly creatureManager: Creature3DManager;
  private readonly hitStop: HitStopController;
  private fx: ArenaFx3D | null = null;
  private detachFx: (() => void) | null = null;
  private viewportHeightPx: number;
  /** World pixels to CSS pixels inside the arena stage. */
  public readonly project: WorldProjector;

  private readonly inputState = new InputState();
  private readonly localMovement: LocalMovementController | null;
  private readonly mockSim: MockPlayerSimulation | null;
  private readonly baseAccessStates: readonly BaseAccessState[];

  // Shared rendered state (maintained in both diorama and live modes)
  private rawLivePlayers: readonly PlayerRenderState[] = [];
  private renderedPlayers: readonly PlayerRenderState[] = [];
  private localPlayerId: string | null = null;
  private localPlayerExplicitlyCleared = false;
  private liveBaseStates: Map<number, BaseRenderState> | null = null;
  private freeCameraPx: ArenaPx;

  private readonly tagWorldPos = new THREE.Vector3();
  private viewportWidthPx: number;
  private localCarrying = false;
  private elapsedMs = 0;
  private lastFrameMs = 0;
  private rafId: number | null = null;
  private disposed = false;

  // FPS & stats sampling
  private framesSinceSample = 0;
  private sampleStartMs = 0;
  private currentFps = 60;
  private lastBlockedReason: MoveRejectReason | null = null;
  private lastStats: Arena3DStats;

  private readonly resizeObserver: ResizeObserver | null;
  private readonly reducedMotionQuery: MediaQueryList | null;
  private readonly handleReducedMotionChangeBound: (e: MediaQueryListEvent) => void;
  private readonly handleKeyDownBound: (e: KeyboardEvent) => void;
  private readonly handleKeyUpBound: (e: KeyboardEvent) => void;
  private readonly handleBlurBound: () => void;
  private readonly handleWindowResizeBound: () => void;

  constructor(container: HTMLElement, options: Arena3DOptions) {
    this.container = container;
    this.arena = options.arena ?? ARENA_CONTRACT;
    this.mode = options.mode;
    this.quality = options.quality;
    this.onStats = options.onStats;

    assertArenaMatchesSharedConfig(this.arena);

    const isDiorama = this.mode === "diorama";
    const lowQuality = this.quality === "low";
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    this.viewportWidthPx = width;
    this.viewportHeightPx = height;

    const dpr = Math.min(window.devicePixelRatio || 1, lowQuality ? 1 : 2);
    const anisotropy = lowQuality ? 1 : 4;

    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    // Scene & night-depot lighting
    this.scene = new THREE.Scene();
    buildLighting(this.scene);

    // Camera rig
    this.cameraRig = new CameraRig(this.arena, width, height, reducedMotion);

    this.hitStop = new HitStopController(reducedMotion);
    this.project = createWorldProjector(this.cameraRig.camera, () => ({
      width: this.viewportWidthPx,
      height: this.viewportHeightPx,
    }));

    // WebGL renderer with ACES filmic tone mapping + sRGB output
    this.renderer = new THREE.WebGLRenderer({
      antialias: !lowQuality,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    configureRendererOutput(this.renderer, lowQuality);
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    container.appendChild(this.renderer.domElement);

    // CSS2D overlay renderer for shipping price tags, name pills, and lock countdown
    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(width, height);
    this.labelRenderer.domElement.style.position = "absolute";
    this.labelRenderer.domElement.style.inset = "0";
    this.labelRenderer.domElement.style.pointerEvents = "none";
    this.labelRenderer.domElement.style.overflow = "hidden";
    container.appendChild(this.labelRenderer.domElement);

    // Compose modular world builders strictly from ARENA_CONTRACT
    buildFloor(this.scene, this.arena, this.resources, {
      anisotropy,
      highQuality: !lowQuality,
    });
    buildWalls(this.scene, this.arena, this.resources, {
      anisotropy,
      shadowsEnabled: !lowQuality,
    });
    this.basesHandle = buildBases(this.scene, this.arena, this.resources, {
      anisotropy,
      shadowsEnabled: !lowQuality,
      lockedBaseIndex: isDiorama ? LOCKED_BASE_INDEX : null,
    });
    this.beltHandle = buildBelt(this.scene, this.arena, this.resources, {
      anisotropy,
      shadowsEnabled: !lowQuality,
    });
    buildLamps(this.scene, this.arena, this.resources, {
      shadowsEnabled: !lowQuality,
    });
    buildProps(this.scene, this.arena, this.resources, {
      anisotropy,
      shadowsEnabled: !lowQuality,
    });

    // Characters & creatures
    this.playerManager = new Player3DManager(this.scene, this.arena, this.resources, {
      shadowsEnabled: !lowQuality,
      reducedMotion,
    });
    this.creatureManager = new Creature3DManager(this.scene, this.arena, {
      showcase: isDiorama,
    });

    this.baseAccessStates = this.arena.bases.map((base) => ({
      baseIndex: base.index,
      active: true,
      locked: isDiorama && base.index === LOCKED_BASE_INDEX,
    }));

    this.freeCameraPx = getPlazaCenterPx(this.arena);

    if (isDiorama) {
      this.localMovement = new LocalMovementController(
        LOCAL_SPAWN_PX.x,
        LOCAL_SPAWN_PX.y,
        0,
        1,
      );
      this.mockSim = new MockPlayerSimulation(this.arena);
      this.syncDioramaPlayers(0);
      this.cameraRig.snapTo(LOCAL_SPAWN_PX);
    } else {
      this.localMovement = null;
      this.mockSim = null;
      this.playerManager.sync([], 0, 0);
      this.cameraRig.snapTo(this.freeCameraPx);
    }

    const initialFocus = this.getFocusWorldPx();
    this.lastStats = {
      fps: 60,
      calls: 0,
      triangles: 0,
      quality: this.quality,
      dpr,
      shadowsEnabled: !lowQuality,
      playerPx: { x: initialFocus.x, y: initialFocus.y },
      blockedReason: null,
      carrying: false,
    };

    // Bind input, reduced-motion & resize listeners
    this.handleKeyDownBound = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (shouldPreventDefaultKey(event.code, event.key)) {
        event.preventDefault();
      }
      if (
        isDiorama &&
        !event.repeat &&
        (event.code === "KeyC" || event.key.toLowerCase() === "c")
      ) {
        this.localCarrying = !this.localCarrying;
      }
      this.inputState.handleKeyDown({
        code: event.code,
        key: event.key,
        repeat: event.repeat,
        timestamp: event.timeStamp,
      });
    };

    this.handleKeyUpBound = (event: KeyboardEvent) => {
      this.inputState.handleKeyUp({
        code: event.code,
        key: event.key,
      });
    };

    this.handleBlurBound = () => {
      this.inputState.clear();
    };

    this.handleWindowResizeBound = () => {
      this.handleResize();
    };

    this.handleReducedMotionChangeBound = (event: MediaQueryListEvent) => {
      this.cameraRig.setReducedMotion(event.matches);
      this.playerManager.setReducedMotion(event.matches);
      this.hitStop.setReducedMotion(event.matches);
      this.fx?.setReducedMotion(event.matches);
    };

    this.reducedMotionQuery =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    this.reducedMotionQuery?.addEventListener("change", this.handleReducedMotionChangeBound);

    window.addEventListener("keydown", this.handleKeyDownBound);
    window.addEventListener("keyup", this.handleKeyUpBound);
    window.addEventListener("blur", this.handleBlurBound);
    window.addEventListener("resize", this.handleWindowResizeBound);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(container);
    } else {
      this.resizeObserver = null;
    }

    // Start RAF loop
    const now = performance.now();
    this.lastFrameMs = now;
    this.sampleStartMs = now;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  /**
   * Feeds decoded player states into the 3D arena renderer (live mode / netcode).
   */
  public setPlayers(players: readonly PlayerRenderState[], deltaMs = 16.67): void {
    if (this.disposed) return;
    this.rawLivePlayers = players;
    this.renderedPlayers = resolvePlayersWithLocal(
      players,
      this.localPlayerId,
      this.localPlayerExplicitlyCleared,
    );

    const local = resolveLocalPlayer(this.renderedPlayers);
    if (local) {
      this.freeCameraPx = { x: local.x, y: local.y };
    }

    this.playerManager.sync(this.renderedPlayers, deltaMs, this.elapsedMs);
  }

  /**
   * Sets which player ID the camera follows and receives local-player highlights.
   */
  public setLocalPlayerId(id: string | null): void {
    if (this.disposed) return;
    this.localPlayerId = id;
    this.localPlayerExplicitlyCleared = id === null;
    if (this.mode === "live") {
      this.renderedPlayers = resolvePlayersWithLocal(
        this.rawLivePlayers,
        this.localPlayerId,
        this.localPlayerExplicitlyCleared,
      );
      const local = resolveLocalPlayer(this.renderedPlayers);
      if (local) {
        this.freeCameraPx = { x: local.x, y: local.y };
      }
      this.playerManager.sync(this.renderedPlayers, 0, this.elapsedMs);
    }
  }

  /**
   * Updates per-base visual states (lock barriers & countdown badges where `lockRemainingMs > 0`).
   */
  public setBases(bases: readonly BaseRenderState[]): void {
    if (this.disposed) return;
    const map = new Map<number, BaseRenderState>();
    for (const base of bases) {
      map.set(base.baseIndex, base);
    }
    this.liveBaseStates = map;
    this.basesHandle.setBases(bases);
  }

  /** Replaces every creature on the belt, on pedestals and in hands (live mode). */
  public setCreatures(creatures: readonly CreatureRenderState[]): void {
    if (this.disposed) return;
    this.creatureManager.setLiveCreatures(creatures);
  }

  /** Plays the 3D effects of `bus`: beams, coins, snap-back trails, shake and hit stop. */
  public attachFx(bus: FxBus, reducedMotion: boolean): () => void {
    this.detachFx?.();
    if (this.disposed) return () => undefined;
    const fx = new ArenaFx3D(this.scene, this.cameraRig.camera, { reducedMotion });
    this.hitStop.setReducedMotion(reducedMotion);
    this.fx = fx;
    const stopEffects = fx.attachBus(bus);
    const stopFreeze = bus.subscribe((event) => {
      if (event.type === "tagged") this.hitStop.trigger();
    });
    const detach = () => {
      if (this.detachFx !== detach) return;
      this.detachFx = null;
      this.fx = null;
      stopFreeze();
      stopEffects();
      fx.dispose();
    };
    this.detachFx = detach;
    return detach;
  }

  /**
   * Read-only snapshot of players currently rendered, with local player flagged `isLocal`.
   */
  public getPlayersSnapshot(): readonly PlayerRenderState[] {
    return this.renderedPlayers;
  }

  /**
   * Read-only lock state for every base in arena order.
   */
  public getBaseLockStates(): readonly { baseIndex: number; locked: boolean }[] {
    return resolveBaseLockStates(
      this.arena,
      this.liveBaseStates,
      this.mode === "diorama" ? LOCKED_BASE_INDEX : null,
    );
  }

  /**
   * Exposes the shared keyboard/touch input state machine for external HUD/touch controls.
   */
  public getInputState(): InputState {
    return this.inputState;
  }

  /**
   * Returns the local player's base index if a local player is active, else `null`.
   */
  public getLocalBaseIndex(): number | null {
    const local = resolveLocalPlayer(this.renderedPlayers);
    return local ? local.baseIndex : null;
  }

  private getFocusWorldPx(): ArenaPx {
    if (this.localMovement) {
      return this.localMovement.getPosition();
    }
    const local = resolveLocalPlayer(this.renderedPlayers);
    if (local) {
      return { x: local.x, y: local.y };
    }
    return this.freeCameraPx;
  }

  private syncDioramaPlayers(deltaMs: number): { readonly x: number; readonly y: number } {
    if (!this.localMovement || !this.mockSim) {
      return ZERO_MOVE_VEC;
    }

    const moveVec = this.inputState.getMoveVector();
    const moveResult = this.localMovement.step(moveVec, deltaMs, {
      playerBaseIndex: LOCAL_BASE_INDEX,
      bases: this.baseAccessStates,
      arena: this.arena,
      carrying: this.localCarrying,
    });
    this.lastBlockedReason = moveResult.blockedReason;

    const localState = moveResult.state;
    const activePlayers: PlayerRenderState[] = [
      {
        id: "local-player",
        name: "Vex",
        baseIndex: LOCAL_BASE_INDEX,
        x: localState.x,
        y: localState.y,
        isLocal: true,
        carrying: this.localCarrying,
        facingX: localState.facingX,
        facingY: localState.facingY,
      },
    ];

    const mockPlayers = this.mockSim.step(deltaMs);
    for (const p of mockPlayers) {
      if (WANDERING_BASE_INDICES.has(p.baseIndex)) {
        activePlayers.push({
          ...p,
          isLocal: false,
        });
      }
    }

    this.renderedPlayers = activePlayers;
    this.playerManager.sync(activePlayers, deltaMs, this.elapsedMs);
    return moveVec;
  }

  /**
   * Enforces shipping-tag visibility rules across every creature tag in the scene:
   * - pedestal tags appear only within ~3 tiles of the focus point / local player
   * - on <= 480 px viewports only the 3 nearest belt tags are shown
   */
  private updateShippingTagVisibility(): void {
    const posPx = this.getFocusWorldPx();
    const playerScene = worldPxToScene(posPx, 0, this.arena.tileSize);

    const tagObjects: Array<{ readonly id: string; readonly obj: CSS2DObject }> = [];
    const candidates: TagVisibilityCandidate[] = [];

    this.scene.updateMatrixWorld();
    this.scene.traverse((object) => {
      if (!(object instanceof CSS2DObject)) return;
      const el = object.element;
      if (!el.classList.contains("depot-tag-root")) return;

      const id = el.dataset.creatureId;
      if (!id) return;
      const kind: TagKind =
        el.dataset.tagKind === "pedestal" || id.startsWith("ped-") ? "pedestal" : "belt";

      object.getWorldPosition(this.tagWorldPos);
      tagObjects.push({ id, obj: object });
      candidates.push({
        id,
        kind,
        x: this.tagWorldPos.x,
        z: this.tagWorldPos.z,
      });
    });

    if (candidates.length === 0) return;

    const visibleIds = computeVisibleTagIds(
      candidates,
      { x: playerScene.x, z: playerScene.z },
      this.viewportWidthPx,
    );

    for (const entry of tagObjects) {
      const show = visibleIds.has(entry.id);
      entry.obj.visible = show;
      entry.obj.element.style.display = show ? "" : "none";
    }
  }

  private readonly tick = (nowMs: number): void => {
    if (this.disposed) return;

    const rawDeltaMs = Math.min(100, Math.max(0, nowMs - this.lastFrameMs));
    const deltaMs = this.hitStop.step(rawDeltaMs).renderDeltaMs;
    this.lastFrameMs = nowMs;
    this.elapsedMs += deltaMs;

    if (this.mode === "diorama") {
      const moveVec = this.syncDioramaPlayers(deltaMs);
      this.beltHandle.update(deltaMs);
      this.basesHandle.update(this.elapsedMs);
      this.creatureManager.update(this.elapsedMs);
      this.cameraRig.update(this.getFocusWorldPx(), moveVec, deltaMs);
    } else {
      const moveVec = this.inputState.getMoveVector();
      this.playerManager.sync(this.renderedPlayers, deltaMs, this.elapsedMs);
      this.beltHandle.update(deltaMs);
      this.basesHandle.update(this.elapsedMs);
      this.creatureManager.update(this.elapsedMs);

      const localPlayer = resolveLocalPlayer(this.renderedPlayers);
      if (localPlayer) {
        this.freeCameraPx = { x: localPlayer.x, y: localPlayer.y };
        this.cameraRig.update(this.freeCameraPx, moveVec, deltaMs);
      } else {
        if (moveVec.x !== 0 || moveVec.y !== 0) {
          this.freeCameraPx = stepFreeCameraPan(
            this.freeCameraPx,
            moveVec,
            deltaMs,
            this.arena,
          );
        }
        this.cameraRig.update(this.freeCameraPx, ZERO_MOVE_VEC, deltaMs);
      }
    }

    this.updateShippingTagVisibility();

    if (this.fx) {
      this.fx.update(deltaMs);
      const shake = this.fx.getCameraShakeOffset(this.viewportHeightPx);
      const { position } = this.cameraRig.camera;
      position.set(position.x + shake.worldX, position.y + shake.worldY, position.z + shake.worldZ);
    }

    this.renderer.render(this.scene, this.cameraRig.camera);
    this.labelRenderer.render(this.scene, this.cameraRig.camera);

    // Sample stats immediately after render so WebGLRenderer.info reflects this frame
    this.framesSinceSample += 1;
    const sampleElapsed = nowMs - this.sampleStartMs;
    if (sampleElapsed >= 250) {
      this.currentFps = Math.round((this.framesSinceSample * 1000) / sampleElapsed);
      this.framesSinceSample = 0;
      this.sampleStartMs = nowMs;

      const pos = this.getFocusWorldPx();
      const local = resolveLocalPlayer(this.renderedPlayers);
      this.lastStats = {
        fps: this.currentFps,
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        quality: this.quality,
        dpr: this.renderer.getPixelRatio(),
        shadowsEnabled: this.renderer.shadowMap.enabled,
        playerPx: { x: Math.round(pos.x), y: Math.round(pos.y) },
        blockedReason: this.lastBlockedReason,
        carrying: this.mode === "diorama" ? this.localCarrying : Boolean(local?.carrying),
      };
      window.__ARENA3D_STATS__ = this.lastStats;
      this.onStats?.(this.lastStats);
    }

    this.rafId = window.requestAnimationFrame(this.tick);
  };

  public handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.viewportWidthPx = width;
    this.viewportHeightPx = height;

    this.cameraRig.resize(width, height);
    this.renderer.setSize(width, height, false);
    this.labelRenderer.setSize(width, height);
  }

  public getStats(): Arena3DStats {
    return this.lastStats;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    window.removeEventListener("keydown", this.handleKeyDownBound);
    window.removeEventListener("keyup", this.handleKeyUpBound);
    window.removeEventListener("blur", this.handleBlurBound);
    window.removeEventListener("resize", this.handleWindowResizeBound);
    this.reducedMotionQuery?.removeEventListener("change", this.handleReducedMotionChangeBound);
    this.resizeObserver?.disconnect();
    this.inputState.clear();

    this.detachFx?.();
    this.creatureManager.dispose();
    this.playerManager.dispose();
    this.basesHandle.dispose();
    this.resources.disposeAll();

    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelRenderer.domElement.remove();

    if (typeof window !== "undefined") {
      delete window.__ARENA3D_STATS__;
    }
  }
}
