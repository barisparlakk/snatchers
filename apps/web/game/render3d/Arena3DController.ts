import * as THREE from "three";
import {
  CSS2DObject,
  CSS2DRenderer,
} from "three/examples/jsm/renderers/CSS2DRenderer.js";
import {
  CONVEYOR_RIDE_DURATION_MS,
  DOOR_LOCK_DURATION_MS,
  LOCK_COUNTDOWN_THRESHOLD_MS,
} from "shared";
import { InputState } from "../input/inputState";
import { isTypingTarget, shouldPreventDefaultKey } from "../input/keymap";
import { LocalMovementController } from "../physics/localMovement";
import type { BaseAccessState, MoveRejectReason } from "../physics/types";
import { ARENA_CONTRACT, assertArenaMatchesSharedConfig } from "../render/arenaData";
import { MockPlayerSimulation } from "../render/mockSimulation";
import { BASE_PALETTE, DEPOT_COLORS, getBaseColorTheme } from "../render/palette";
import type { ArenaContract, PlayerRenderState } from "../render/types";
import { Creature3DManager } from "./creatures";
import {
  computeCameraDistance,
  extractWallInstances,
  worldPxToScene,
  worldRectToScene,
} from "./math";
import { createLockCountdownElement, createPlayerNamePillElement } from "./tags";
import {
  createBarrierTexture,
  createBaseFloorTexture,
  createBeltSurfaceTexture,
  createGroundShadowTexture,
  createHazardStripeTexture,
  createWallBlockTexture,
  createYardFloorTexture,
} from "./textures";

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
}

export interface Arena3DOptions {
  readonly quality: Arena3DQuality;
  readonly arena?: ArenaContract;
  readonly onStats?: (stats: Arena3DStats) => void;
}

interface PlayerVisual {
  readonly id: string;
  readonly baseIndex: number;
  readonly isLocal: boolean;
  readonly root: THREE.Group;
  readonly bodyGroup: THREE.Group;
  readonly label: CSS2DObject;
  readonly lastPos: { x: number; z: number };
  walkPhase: number;
}

declare global {
  interface Window {
    __ARENA3D_STATS__?: Arena3DStats;
  }
}

const CAMERA_TILT_RAD = (55 * Math.PI) / 180;
const CAMERA_FOV_DEG = 38;
const CAMERA_BASE_DISTANCE = 24.5;
const WALL_HEIGHT = 1.2;
const LOCKED_BASE_INDEX = 1;
const LOCAL_BASE_INDEX = 0;
const WANDERING_BASE_INDICES = new Set([2, 3, 5]);
// Spawn in the open plaza just south of locked Base 1 and north of the conveyor belt
const LOCAL_SPAWN_PX = { x: 800, y: 472 } as const;

/**
 * Self-contained Three.js 3D arena diorama controller for `/dev/arena3d`.
 * Reads geometry strictly from `ARENA_CONTRACT`, reuses `InputState` + `LocalMovementController`
 * for exact 2D wall/door collision parity, and disposes every GPU and DOM resource on unmount.
 */
export class Arena3DController {
  private readonly container: HTMLElement;
  private readonly arena: ArenaContract;
  private readonly quality: Arena3DQuality;
  private readonly onStats?: (stats: Arena3DStats) => void;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];

  private readonly inputState = new InputState();
  private readonly localMovement: LocalMovementController;
  private readonly mockSim: MockPlayerSimulation;
  private readonly baseAccessStates: readonly BaseAccessState[];

  private readonly creatureManager: Creature3DManager;
  private readonly playerVisuals = new Map<string, PlayerVisual>();
  private readonly playerCapsuleGeo: THREE.CapsuleGeometry;
  private readonly playerCollarGeo: THREE.TorusGeometry;
  private readonly playerVisorGeo: THREE.BoxGeometry;
  private readonly playerShadowGeo: THREE.PlaneGeometry;
  private readonly playerShadowMat: THREE.MeshBasicMaterial;
  private readonly playerVisorMat: THREE.MeshStandardMaterial;
  private readonly localRingGeo: THREE.RingGeometry;
  private readonly localRingMat: THREE.MeshBasicMaterial;

  private beltTexture: THREE.CanvasTexture | null = null;
  private lockBarrierMat: THREE.MeshBasicMaterial | null = null;
  private lockBadgeHandle: {
    element: HTMLDivElement;
    update: (remainingMs: number, urgent: boolean) => void;
  } | null = null;
  private lockBadgeObject: CSS2DObject | null = null;

  private readonly cameraLookTarget = new THREE.Vector3();
  private cameraDistance = CAMERA_BASE_DISTANCE;
  private beltSpeedUnitsPerSec: number;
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
  private readonly handleKeyDownBound: (e: KeyboardEvent) => void;
  private readonly handleKeyUpBound: (e: KeyboardEvent) => void;
  private readonly handleBlurBound: () => void;
  private readonly handleWindowResizeBound: () => void;

  constructor(container: HTMLElement, options: Arena3DOptions) {
    this.container = container;
    this.arena = options.arena ?? ARENA_CONTRACT;
    this.quality = options.quality;
    this.onStats = options.onStats;

    assertArenaMatchesSharedConfig(this.arena);

    const lowQuality = this.quality === "low";
    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, lowQuality ? 1 : 2);
    const anisotropy = lowQuality ? 1 : 4;

    // Scene & night-shift ink atmosphere
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(DEPOT_COLORS.ink);
    this.scene.fog = new THREE.Fog(DEPOT_COLORS.ink, 40, 78);

    this.camera = new THREE.PerspectiveCamera(
      CAMERA_FOV_DEG,
      width / height,
      0.5,
      140,
    );
    this.cameraDistance = computeCameraDistance(width / height, CAMERA_BASE_DISTANCE);

    // WebGL renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: !lowQuality,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.2;
    this.renderer.shadowMap.enabled = !lowQuality;
    if (!lowQuality) {
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
    }
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    container.appendChild(this.renderer.domElement);

    // CSS2D overlay renderer for shipping price tags, name pills, and lock timer
    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(width, height);
    this.labelRenderer.domElement.style.position = "absolute";
    this.labelRenderer.domElement.style.inset = "0";
    this.labelRenderer.domElement.style.pointerEvents = "none";
    this.labelRenderer.domElement.style.overflow = "hidden";
    container.appendChild(this.labelRenderer.domElement);

    // Shared player geometries/materials
    const playerShadowTex = createGroundShadowTexture();
    this.ownedTextures.push(playerShadowTex);

    this.playerCapsuleGeo = new THREE.CapsuleGeometry(0.27, 0.42, 6, 14);
    this.playerCollarGeo = new THREE.TorusGeometry(0.25, 0.04, 6, 16);
    this.playerCollarGeo.rotateX(Math.PI / 2);
    this.playerVisorGeo = new THREE.BoxGeometry(0.3, 0.12, 0.14);
    this.playerShadowGeo = new THREE.PlaneGeometry(0.92, 0.92);
    this.playerShadowGeo.rotateX(-Math.PI / 2);
    this.localRingGeo = new THREE.RingGeometry(0.43, 0.52, 32);
    this.localRingGeo.rotateX(-Math.PI / 2);

    this.playerShadowMat = new THREE.MeshBasicMaterial({
      map: playerShadowTex,
      transparent: true,
      depthWrite: false,
    });
    this.playerVisorMat = new THREE.MeshStandardMaterial({
      color: DEPOT_COLORS.ink,
      roughness: 0.7,
      metalness: 0.15,
    });
    this.localRingMat = new THREE.MeshBasicMaterial({
      color: DEPOT_COLORS.chalk,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });

    this.ownedGeometries.push(
      this.playerCapsuleGeo,
      this.playerCollarGeo,
      this.playerVisorGeo,
      this.playerShadowGeo,
      this.localRingGeo,
    );
    this.ownedMaterials.push(
      this.playerShadowMat,
      this.playerVisorMat,
      this.localRingMat,
    );

    // Belt speed in scene units/sec derived from contract + shared ride duration
    const beltLengthUnits = this.arena.belt.lengthPx / this.arena.tileSize;
    this.beltSpeedUnitsPerSec = beltLengthUnits / (CONVEYOR_RIDE_DURATION_MS / 1000);

    // Build world geometry from ARENA_CONTRACT
    this.buildLights();
    this.buildFloor(anisotropy, !lowQuality);
    this.buildWalls(anisotropy, !lowQuality);
    this.buildBases(anisotropy, !lowQuality);
    this.buildBelt(anisotropy, !lowQuality);
    this.buildSodiumLamps(!lowQuality);
    this.buildLockedRivalDoor();

    // Creatures (pedestals + animated conveyor spawner)
    this.creatureManager = new Creature3DManager(this.scene, this.arena);

    // Movement & players
    this.localMovement = new LocalMovementController(
      LOCAL_SPAWN_PX.x,
      LOCAL_SPAWN_PX.y,
      0,
      1,
    );
    this.baseAccessStates = this.arena.bases.map((base) => ({
      baseIndex: base.index,
      active: true,
      locked: base.index === LOCKED_BASE_INDEX,
    }));
    this.mockSim = new MockPlayerSimulation(this.arena);

    this.syncPlayers(0);

    // Snap camera immediately onto local player on frame 0
    const spawnScene = worldPxToScene(LOCAL_SPAWN_PX, 0.35, this.arena.tileSize);
    this.cameraLookTarget.set(spawnScene.x, 0.35, spawnScene.z + 0.15);
    this.applyCameraTransform();

    this.lastStats = {
      fps: 60,
      calls: 0,
      triangles: 0,
      quality: this.quality,
      dpr,
      shadowsEnabled: !lowQuality,
      playerPx: { x: LOCAL_SPAWN_PX.x, y: LOCAL_SPAWN_PX.y },
      blockedReason: null,
    };

    // Bind input & resize listeners
    this.handleKeyDownBound = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (shouldPreventDefaultKey(event.code, event.key)) {
        event.preventDefault();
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

  private buildLights(): void {
    // Cool night-shift ambient in ink/asphalt blue-violet
    const hemi = new THREE.HemisphereLight(0x7c7cc2, 0x2c2a4d, 2.15);
    this.scene.add(hemi);

    // Subtle cool overhead moon/skylight so matte wall planes and yard lines separate cleanly
    const moon = new THREE.DirectionalLight(0xa3a9eb, 1.35);
    moon.position.set(22, 36, 26);
    this.scene.add(moon);
  }

  private buildFloor(anisotropy: number, receiveShadows: boolean): void {
    // Dark ink outer apron extending beyond the 60x40 yard walls
    const apronGeo = new THREE.PlaneGeometry(160, 140);
    apronGeo.rotateX(-Math.PI / 2);
    const apronMat = new THREE.MeshBasicMaterial({ color: DEPOT_COLORS.ink });
    const apron = new THREE.Mesh(apronGeo, apronMat);
    apron.position.set(this.arena.widthTiles / 2, -0.02, this.arena.heightTiles / 2);
    this.scene.add(apron);
    this.ownedGeometries.push(apronGeo);
    this.ownedMaterials.push(apronMat);

    // Main asphalt freight-yard floor
    const floorTex = createYardFloorTexture(this.arena, anisotropy);
    this.ownedTextures.push(floorTex);

    const floorGeo = new THREE.PlaneGeometry(
      this.arena.widthTiles,
      this.arena.heightTiles,
    );
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTex,
      roughness: 0.94,
      metalness: 0.04,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.set(this.arena.widthTiles / 2, 0, this.arena.heightTiles / 2);
    floor.receiveShadow = receiveShadows;
    this.scene.add(floor);
    this.ownedGeometries.push(floorGeo);
    this.ownedMaterials.push(floorMat);
  }

  private buildWalls(anisotropy: number, shadowsEnabled: boolean): void {
    const wallInstances = extractWallInstances(this.arena);
    const boxGeo = new THREE.BoxGeometry(1, WALL_HEIGHT, 1);

    // Per-vertex colors on the single BoxGeometry give a lighter slate cap on +Y
    // and matte panel/ink walls on the sides while keeping all walls in 1 draw call.
    const posAttr = boxGeo.attributes.position;
    const normAttr = boxGeo.attributes.normal;
    const colors = new Float32Array(posAttr.count * 3);

    const capColor = new THREE.Color(0x5b5888);
    const sideTopColor = new THREE.Color(0x343259);
    const sideBottomColor = new THREE.Color(0x211f3d);

    for (let i = 0; i < posAttr.count; i += 1) {
      const ny = normAttr.getY(i);
      const py = posAttr.getY(i);
      const c = ny > 0.5 ? capColor : py > 0 ? sideTopColor : sideBottomColor;
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    boxGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));

    const wallTex = createWallBlockTexture(anisotropy);
    this.ownedTextures.push(wallTex);

    const wallMat = new THREE.MeshStandardMaterial({
      map: wallTex,
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.06,
    });

    const mesh = new THREE.InstancedMesh(boxGeo, wallMat, wallInstances.length);
    mesh.castShadow = shadowsEnabled;
    mesh.receiveShadow = shadowsEnabled;

    const dummy = new THREE.Object3D();
    for (let i = 0; i < wallInstances.length; i += 1) {
      const tile = wallInstances[i];
      dummy.position.set(tile.x, WALL_HEIGHT / 2, tile.z);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();

    this.scene.add(mesh);
    this.ownedGeometries.push(boxGeo);
    this.ownedMaterials.push(wallMat);
  }

  private buildBases(anisotropy: number, shadowsEnabled: boolean): void {
    const baseCount = this.arena.bases.length;
    const totalPedestals = this.arena.bases.reduce(
      (sum, base) => sum + base.pedestals.length,
      0,
    );

    // 1. Interior crew-coloured floors + interior crew point lights
    const interiorGeo = new THREE.PlaneGeometry(1, 1);
    interiorGeo.rotateX(-Math.PI / 2);
    this.ownedGeometries.push(interiorGeo);

    for (const base of this.arena.bases) {
      const theme = getBaseColorTheme(base.index);
      const interiorRect = worldRectToScene(base.interiorPxRect, this.arena.tileSize);
      const floorTex = createBaseFloorTexture(theme, anisotropy);
      this.ownedTextures.push(floorTex);

      const floorMat = new THREE.MeshStandardMaterial({
        map: floorTex,
        roughness: 0.9,
        metalness: 0.05,
      });
      this.ownedMaterials.push(floorMat);

      const floorMesh = new THREE.Mesh(interiorGeo, floorMat);
      floorMesh.scale.set(interiorRect.w, 1, interiorRect.d);
      floorMesh.position.set(interiorRect.cx, 0.015, interiorRect.cz);
      floorMesh.receiveShadow = shadowsEnabled;
      this.scene.add(floorMesh);

      // Soft crew point light illuminating each lockup from inside
      const light = new THREE.PointLight(theme.fill, 14, 11, 1.45);
      light.position.set(interiorRect.cx, 1.85, interiorRect.cz);
      this.scene.add(light);
    }

    // 2. Doorway hazard stripe plates (1 InstancedMesh for all 6 doors)
    const hazardTex = createHazardStripeTexture(anisotropy);
    this.ownedTextures.push(hazardTex);
    const hazardGeo = new THREE.PlaneGeometry(1, 1);
    hazardGeo.rotateX(-Math.PI / 2);
    const hazardMat = new THREE.MeshStandardMaterial({
      map: hazardTex,
      roughness: 0.92,
      metalness: 0.04,
    });
    const hazardMesh = new THREE.InstancedMesh(hazardGeo, hazardMat, baseCount);
    hazardMesh.receiveShadow = shadowsEnabled;

    // 3. Bank kiosks (3 InstancedMeshes: body, crew trim cap, console screen)
    const kioskBodyGeo = new THREE.BoxGeometry(0.95, 0.78, 0.5);
    const kioskTrimGeo = new THREE.BoxGeometry(1.0, 0.1, 0.55);
    const kioskScreenGeo = new THREE.BoxGeometry(0.56, 0.24, 0.06);

    const kioskBodyMat = new THREE.MeshStandardMaterial({
      color: DEPOT_COLORS.panel,
      roughness: 0.88,
      metalness: 0.12,
    });
    const kioskTrimMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.08,
    });
    const kioskScreenMat = new THREE.MeshBasicMaterial({
      color: DEPOT_COLORS.chalk,
    });

    const kioskBodyMesh = new THREE.InstancedMesh(kioskBodyGeo, kioskBodyMat, baseCount);
    const kioskTrimMesh = new THREE.InstancedMesh(kioskTrimGeo, kioskTrimMat, baseCount);
    const kioskScreenMesh = new THREE.InstancedMesh(kioskScreenGeo, kioskScreenMat, baseCount);
    kioskBodyMesh.castShadow = shadowsEnabled;
    kioskBodyMesh.receiveShadow = shadowsEnabled;

    // 4. Pedestals (2 InstancedMeshes for all 36 pedestals: cylinder body + crew rim ring)
    const pedBodyGeo = new THREE.CylinderGeometry(0.34, 0.42, 0.24, 16);
    const pedRimGeo = new THREE.TorusGeometry(0.35, 0.048, 8, 20);
    pedRimGeo.rotateX(Math.PI / 2);

    const pedBodyMat = new THREE.MeshStandardMaterial({
      color: DEPOT_COLORS.panel,
      roughness: 0.88,
      metalness: 0.1,
    });
    const pedRimMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.08,
    });

    const pedBodyMesh = new THREE.InstancedMesh(pedBodyGeo, pedBodyMat, totalPedestals);
    const pedRimMesh = new THREE.InstancedMesh(pedRimGeo, pedRimMat, totalPedestals);
    pedBodyMesh.castShadow = shadowsEnabled;
    pedBodyMesh.receiveShadow = shadowsEnabled;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let pedIdx = 0;

    for (let b = 0; b < baseCount; b += 1) {
      const base = this.arena.bases[b];
      const theme = BASE_PALETTE[base.index % BASE_PALETTE.length];

      // Hazard doorway strip
      const doorRect = worldRectToScene(base.door.pxRect, this.arena.tileSize);
      dummy.position.set(doorRect.cx, 0.022, doorRect.cz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(doorRect.w, 1, doorRect.d);
      dummy.updateMatrix();
      hazardMesh.setMatrixAt(b, dummy.matrix);

      // Bank kiosk
      const kioskPos = worldPxToScene(base.kiosk, 0, this.arena.tileSize);
      dummy.scale.set(1, 1, 1);
      dummy.position.set(kioskPos.x, 0.39, kioskPos.z);
      dummy.updateMatrix();
      kioskBodyMesh.setMatrixAt(b, dummy.matrix);

      dummy.position.set(kioskPos.x, 0.82, kioskPos.z);
      dummy.updateMatrix();
      kioskTrimMesh.setMatrixAt(b, dummy.matrix);
      color.setHex(theme.fill);
      kioskTrimMesh.setColorAt(b, color);

      const screenZOffset = base.side === "top" ? 0.25 : -0.25;
      dummy.position.set(kioskPos.x, 0.56, kioskPos.z + screenZOffset);
      dummy.updateMatrix();
      kioskScreenMesh.setMatrixAt(b, dummy.matrix);

      // 6 pedestals
      color.setHex(theme.rim);
      for (const ped of base.pedestals) {
        const p = worldPxToScene(ped.px, 0, this.arena.tileSize);
        dummy.position.set(p.x, 0.12, p.z);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        pedBodyMesh.setMatrixAt(pedIdx, dummy.matrix);

        dummy.position.set(p.x, 0.24, p.z);
        dummy.updateMatrix();
        pedRimMesh.setMatrixAt(pedIdx, dummy.matrix);
        pedRimMesh.setColorAt(pedIdx, color);
        pedIdx += 1;
      }
    }

    hazardMesh.instanceMatrix.needsUpdate = true;
    kioskBodyMesh.instanceMatrix.needsUpdate = true;
    kioskTrimMesh.instanceMatrix.needsUpdate = true;
    if (kioskTrimMesh.instanceColor) kioskTrimMesh.instanceColor.needsUpdate = true;
    kioskScreenMesh.instanceMatrix.needsUpdate = true;
    pedBodyMesh.instanceMatrix.needsUpdate = true;
    pedRimMesh.instanceMatrix.needsUpdate = true;
    if (pedRimMesh.instanceColor) pedRimMesh.instanceColor.needsUpdate = true;

    this.scene.add(
      hazardMesh,
      kioskBodyMesh,
      kioskTrimMesh,
      kioskScreenMesh,
      pedBodyMesh,
      pedRimMesh,
    );

    this.ownedGeometries.push(
      hazardGeo,
      kioskBodyGeo,
      kioskTrimGeo,
      kioskScreenGeo,
      pedBodyGeo,
      pedRimGeo,
    );
    this.ownedMaterials.push(
      hazardMat,
      kioskBodyMat,
      kioskTrimMat,
      kioskScreenMat,
      pedBodyMat,
      pedRimMat,
    );
  }

  private buildBelt(anisotropy: number, shadowsEnabled: boolean): void {
    const beltRect = worldRectToScene(this.arena.belt.pxRect, this.arena.tileSize);

    // Belt steel bed
    const bedGeo = new THREE.BoxGeometry(beltRect.w, 0.24, beltRect.d);
    const bedMat = new THREE.MeshStandardMaterial({
      color: DEPOT_COLORS.ink,
      roughness: 0.9,
      metalness: 0.15,
    });
    const bedMesh = new THREE.Mesh(bedGeo, bedMat);
    bedMesh.position.set(beltRect.cx, 0.12, beltRect.cz);
    bedMesh.castShadow = shadowsEnabled;
    bedMesh.receiveShadow = shadowsEnabled;
    this.scene.add(bedMesh);

    // Side steel rails (north & south)
    const railGeo = new THREE.BoxGeometry(beltRect.w + 0.12, 0.34, 0.14);
    const railMat = new THREE.MeshStandardMaterial({
      color: 0x312f50,
      roughness: 0.85,
      metalness: 0.18,
    });
    const northRail = new THREE.Mesh(railGeo, railMat);
    northRail.position.set(beltRect.cx, 0.18, beltRect.z + 0.05);
    northRail.castShadow = shadowsEnabled;
    northRail.receiveShadow = shadowsEnabled;

    const southRail = new THREE.Mesh(railGeo, railMat);
    southRail.position.set(beltRect.cx, 0.18, beltRect.z + beltRect.d - 0.05);
    southRail.castShadow = shadowsEnabled;
    southRail.receiveShadow = shadowsEnabled;
    this.scene.add(northRail, southRail);

    // Instanced rollers along the belt bed
    const rollerCount = Math.max(8, Math.floor(beltRect.w / 1.5));
    const rollerGeo = new THREE.CylinderGeometry(0.1, 0.1, beltRect.d - 0.18, 10);
    rollerGeo.rotateX(Math.PI / 2);
    const rollerMat = new THREE.MeshStandardMaterial({
      color: 0x3f3d62,
      roughness: 0.78,
      metalness: 0.24,
    });
    const rollerMesh = new THREE.InstancedMesh(rollerGeo, rollerMat, rollerCount);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < rollerCount; i += 1) {
      const t = (i + 0.5) / rollerCount;
      const rx = beltRect.x + t * beltRect.w;
      dummy.position.set(rx, 0.21, beltRect.cz);
      dummy.updateMatrix();
      rollerMesh.setMatrixAt(i, dummy.matrix);
    }
    rollerMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(rollerMesh);

    // Moving dark belt surface with sodium chevrons
    const beltTex = createBeltSurfaceTexture(anisotropy);
    this.beltTexture = beltTex;
    this.ownedTextures.push(beltTex);

    const surfaceGeo = new THREE.PlaneGeometry(beltRect.w - 0.2, beltRect.d - 0.24);
    surfaceGeo.rotateX(-Math.PI / 2);
    const surfaceMat = new THREE.MeshStandardMaterial({
      map: beltTex,
      roughness: 0.9,
      metalness: 0.05,
    });
    const surfaceMesh = new THREE.Mesh(surfaceGeo, surfaceMat);
    surfaceMesh.position.set(beltRect.cx, 0.285, beltRect.cz);
    surfaceMesh.receiveShadow = shadowsEnabled;
    this.scene.add(surfaceMesh);

    // Entry hopper hood (left) & exit chute hood (right)
    const hoodGeo = new THREE.BoxGeometry(0.75, 1.15, beltRect.d + 0.24);
    const hoodMat = new THREE.MeshStandardMaterial({
      color: DEPOT_COLORS.panel,
      roughness: 0.88,
      metalness: 0.12,
    });
    const trimGeo = new THREE.BoxGeometry(0.8, 0.09, beltRect.d + 0.28);
    const trimMat = new THREE.MeshBasicMaterial({ color: DEPOT_COLORS.sodium });

    const entryHood = new THREE.Mesh(hoodGeo, hoodMat);
    entryHood.position.set(beltRect.x + 0.15, 0.58, beltRect.cz);
    entryHood.castShadow = shadowsEnabled;
    const entryTrim = new THREE.Mesh(trimGeo, trimMat);
    entryTrim.position.set(beltRect.x + 0.15, 1.16, beltRect.cz);

    const exitHood = new THREE.Mesh(hoodGeo, hoodMat);
    exitHood.position.set(beltRect.x + beltRect.w - 0.15, 0.58, beltRect.cz);
    exitHood.castShadow = shadowsEnabled;
    const exitTrim = new THREE.Mesh(trimGeo, trimMat);
    exitTrim.position.set(beltRect.x + beltRect.w - 0.15, 1.16, beltRect.cz);

    this.scene.add(entryHood, entryTrim, exitHood, exitTrim);

    this.ownedGeometries.push(bedGeo, railGeo, rollerGeo, surfaceGeo, hoodGeo, trimGeo);
    this.ownedMaterials.push(bedMat, railMat, rollerMat, surfaceMat, hoodMat, trimMat);
  }

  private buildSodiumLamps(shadowsEnabled: boolean): void {
    const beltRect = worldRectToScene(this.arena.belt.pxRect, this.arena.tileSize);
    const lampCount = 5;
    const marginX = 3.2;
    const spanX = beltRect.w - marginX * 2;
    const poleZ = beltRect.z - 0.55;
    const poleHeight = 3.6;

    const poleGeo = new THREE.CylinderGeometry(0.08, 0.11, poleHeight, 8);
    const armGeo = new THREE.BoxGeometry(0.1, 0.09, 1.05);
    const hoodGeo = new THREE.CylinderGeometry(0.24, 0.42, 0.2, 8);
    const bulbGeo = new THREE.BoxGeometry(0.46, 0.07, 0.26);

    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x2e2c4b,
      roughness: 0.85,
      metalness: 0.22,
    });
    const bulbMat = new THREE.MeshBasicMaterial({
      color: DEPOT_COLORS.sodium,
    });

    const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, lampCount);
    const armMesh = new THREE.InstancedMesh(armGeo, poleMat, lampCount);
    const hoodMesh = new THREE.InstancedMesh(hoodGeo, poleMat, lampCount);
    const bulbMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, lampCount);

    const dummy = new THREE.Object3D();

    for (let i = 0; i < lampCount; i += 1) {
      const t = i / (lampCount - 1);
      const lx = beltRect.x + marginX + t * spanX;
      const headZ = beltRect.z + 0.42;

      dummy.position.set(lx, poleHeight / 2, poleZ);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      poleMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(lx, poleHeight - 0.05, (poleZ + headZ) / 2);
      dummy.updateMatrix();
      armMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(lx, poleHeight - 0.14, headZ);
      dummy.updateMatrix();
      hoodMesh.setMatrixAt(i, dummy.matrix);

      dummy.position.set(lx, poleHeight - 0.25, headZ);
      dummy.updateMatrix();
      bulbMesh.setMatrixAt(i, dummy.matrix);

      // Warm sodium SpotLight casting a pool onto the belt & adjacent asphalt
      const spot = new THREE.SpotLight(
        DEPOT_COLORS.sodium,
        68,
        19,
        Math.PI / 2.65,
        0.72,
        1.4,
      );
      spot.position.set(lx, poleHeight - 0.28, headZ);
      spot.target.position.set(lx, 0, beltRect.cz + 0.35);

      // Only 3 of the 5 sodium lamps cast shadows in high quality; 0 in ?q=low
      const castsShadow = shadowsEnabled && (i === 0 || i === 2 || i === 4);
      spot.castShadow = castsShadow;
      if (castsShadow) {
        spot.shadow.mapSize.set(512, 512);
        spot.shadow.bias = -0.0012;
        spot.shadow.normalBias = 0.03;
        spot.shadow.camera.near = 0.8;
        spot.shadow.camera.far = 19;
      }

      this.scene.add(spot);
      this.scene.add(spot.target);
    }

    poleMesh.instanceMatrix.needsUpdate = true;
    armMesh.instanceMatrix.needsUpdate = true;
    hoodMesh.instanceMatrix.needsUpdate = true;
    bulbMesh.instanceMatrix.needsUpdate = true;

    this.scene.add(poleMesh, armMesh, hoodMesh, bulbMesh);
    this.ownedGeometries.push(poleGeo, armGeo, hoodGeo, bulbGeo);
    this.ownedMaterials.push(poleMat, bulbMat);
  }

  private buildLockedRivalDoor(): void {
    const lockedBase = this.arena.bases[LOCKED_BASE_INDEX];
    if (!lockedBase) return;

    const doorRect = worldRectToScene(lockedBase.door.pxRect, this.arena.tileSize);
    const barrierTex = createBarrierTexture();
    this.ownedTextures.push(barrierTex);

    const barrierGeo = new THREE.BoxGeometry(doorRect.w - 0.08, 1.24, 0.14);
    const barrierMat = new THREE.MeshBasicMaterial({
      map: barrierTex,
      color: DEPOT_COLORS.alarm,
      transparent: true,
      opacity: 0.68,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.lockBarrierMat = barrierMat;

    const barrierMesh = new THREE.Mesh(barrierGeo, barrierMat);
    barrierMesh.position.set(doorRect.cx, 0.62, doorRect.cz);
    this.scene.add(barrierMesh);

    const badge = createLockCountdownElement(DOOR_LOCK_DURATION_MS / 1000);
    const badgeObj = new CSS2DObject(badge.element);
    badgeObj.position.set(doorRect.cx, 1.58, doorRect.cz);
    this.scene.add(badgeObj);

    this.lockBadgeHandle = badge;
    this.lockBadgeObject = badgeObj;
    this.ownedGeometries.push(barrierGeo);
    this.ownedMaterials.push(barrierMat);
  }

  private createPlayerVisual(player: PlayerRenderState): PlayerVisual {
    const theme = getBaseColorTheme(player.baseIndex);
    const isLocal = player.isLocal === true;

    const root = new THREE.Group();
    const bodyGroup = new THREE.Group();
    root.add(bodyGroup);

    const shadow = new THREE.Mesh(this.playerShadowGeo, this.playerShadowMat);
    shadow.position.y = 0.024;
    root.add(shadow);

    if (isLocal) {
      const ring = new THREE.Mesh(this.localRingGeo, this.localRingMat);
      ring.position.y = 0.036;
      root.add(ring);
    }

    const bodyMat = new THREE.MeshStandardMaterial({
      color: theme.fill,
      emissive: theme.fill,
      emissiveIntensity: 0.22,
      roughness: 0.82,
      metalness: 0.06,
    });
    const collarMat = new THREE.MeshStandardMaterial({
      color: theme.rim,
      emissive: theme.rim,
      emissiveIntensity: 0.16,
      roughness: 0.72,
      metalness: 0.06,
    });
    this.ownedMaterials.push(bodyMat, collarMat);

    const capsule = new THREE.Mesh(this.playerCapsuleGeo, bodyMat);
    capsule.position.y = 0.5;
    capsule.castShadow = this.quality === "high";
    capsule.receiveShadow = this.quality === "high";
    bodyGroup.add(capsule);

    const collar = new THREE.Mesh(this.playerCollarGeo, collarMat);
    collar.position.y = 0.68;
    bodyGroup.add(collar);

    const visor = new THREE.Mesh(this.playerVisorGeo, this.playerVisorMat);
    visor.position.set(0, 0.66, 0.21);
    bodyGroup.add(visor);

    const labelEl = createPlayerNamePillElement(player.name, theme.rimHex, isLocal);
    const label = new CSS2DObject(labelEl);
    label.position.set(0, 1.24, 0);
    root.add(label);

    const pos = worldPxToScene({ x: player.x, y: player.y }, 0, this.arena.tileSize);
    root.position.set(pos.x, 0, pos.z);
    this.scene.add(root);

    return {
      id: player.id,
      baseIndex: player.baseIndex,
      isLocal,
      root,
      bodyGroup,
      label,
      lastPos: { x: pos.x, z: pos.z },
      walkPhase: player.baseIndex * 1.1,
    };
  }

  private syncPlayers(deltaMs: number): void {
    // 1. Local player: reuse InputState + LocalMovementController (validateMove blocks walls & locked doors)
    const moveVec = this.inputState.getMoveVector();
    const moveResult = this.localMovement.step(moveVec, deltaMs, {
      playerBaseIndex: LOCAL_BASE_INDEX,
      bases: this.baseAccessStates,
      arena: this.arena,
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
        facingX: localState.facingX,
        facingY: localState.facingY,
      },
    ];

    // 2. 3 wandering rival players from read-only MockPlayerSimulation
    const mockPlayers = this.mockSim.step(deltaMs);
    for (const p of mockPlayers) {
      if (WANDERING_BASE_INDICES.has(p.baseIndex)) {
        activePlayers.push({
          ...p,
          isLocal: false,
        });
      }
    }

    const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));

    for (const p of activePlayers) {
      let visual = this.playerVisuals.get(p.id);
      if (!visual) {
        visual = this.createPlayerVisual(p);
        this.playerVisuals.set(p.id, visual);
      }

      const nextPos = worldPxToScene({ x: p.x, y: p.y }, 0, this.arena.tileSize);
      const speed = Math.hypot(nextPos.x - visual.lastPos.x, nextPos.z - visual.lastPos.z);
      visual.lastPos.x = nextPos.x;
      visual.lastPos.z = nextPos.z;
      visual.root.position.set(nextPos.x, 0, nextPos.z);

      // Rotate capsule visor to face movement direction
      const fx = p.facingX ?? 0;
      const fy = p.facingY ?? 1;
      if (Math.hypot(fx, fy) > 0.01) {
        visual.bodyGroup.rotation.y = Math.atan2(fx, fy);
      }

      // Subtle tactile walk bounce
      if (speed > 0.002) {
        visual.walkPhase += dtSec * 14;
        visual.bodyGroup.position.y = Math.abs(Math.sin(visual.walkPhase)) * 0.08;
      } else {
        visual.bodyGroup.position.y *= Math.max(0, 1 - dtSec * 12);
      }
    }
  }

  private applyCameraTransform(): void {
    const dy = Math.sin(CAMERA_TILT_RAD) * this.cameraDistance;
    const dz = Math.cos(CAMERA_TILT_RAD) * this.cameraDistance;
    this.camera.position.set(
      this.cameraLookTarget.x,
      this.cameraLookTarget.y + dy,
      this.cameraLookTarget.z + dz,
    );
    this.camera.lookAt(this.cameraLookTarget);
  }

  private updateCamera(deltaMs: number): void {
    const posPx = this.localMovement.getPosition();
    const playerScene = worldPxToScene(posPx, 0.35, this.arena.tileSize);

    // Clamp look target softly inside the arena so edges stay tidy
    const marginX = 5;
    const marginZ = 4;
    const desiredX = Math.min(
      this.arena.widthTiles - marginX,
      Math.max(marginX, playerScene.x),
    );
    const desiredZ = Math.min(
      this.arena.heightTiles - marginZ,
      Math.max(marginZ, playerScene.z + 0.15),
    );

    const alpha = 1 - Math.exp(-8 * Math.min(0.1, deltaMs / 1000));
    this.cameraLookTarget.x += (desiredX - this.cameraLookTarget.x) * alpha;
    this.cameraLookTarget.z += (desiredZ - this.cameraLookTarget.z) * alpha;
    this.applyCameraTransform();
  }

  private updateAnimatedProps(deltaMs: number): void {
    const dtSec = Math.min(0.1, Math.max(0, deltaMs / 1000));

    // Scroll belt chevrons left-to-right matching creature travel speed
    if (this.beltTexture) {
      const beltWidthUnits = this.arena.belt.pxRect.w / this.arena.tileSize;
      const repeats = this.beltTexture.repeat.x;
      const unitsPerRepeat = beltWidthUnits / repeats;
      this.beltTexture.offset.x =
        (this.beltTexture.offset.x - (this.beltSpeedUnitsPerSec * dtSec) / unitsPerRepeat) % 1;
    }

    // Animate locked rival doorway countdown & barrier pulse
    if (this.lockBarrierMat && this.lockBadgeHandle) {
      // Loop a 30s lock countdown starting at 24s remaining so the demo stays live
      const cycleElapsed = (this.elapsedMs + 6000) % DOOR_LOCK_DURATION_MS;
      const remainingMs = DOOR_LOCK_DURATION_MS - cycleElapsed;
      const urgent = remainingMs <= LOCK_COUNTDOWN_THRESHOLD_MS;

      this.lockBadgeHandle.update(remainingMs, urgent);
      const pulse = 0.56 + Math.sin((this.elapsedMs / 1000) * (urgent ? 8 : 3.2)) * 0.14;
      this.lockBarrierMat.opacity = pulse;
      this.lockBarrierMat.color.setHex(
        urgent ? DEPOT_COLORS.alarm : DEPOT_COLORS.sodium,
      );
    }
  }

  private readonly tick = (nowMs: number): void => {
    if (this.disposed) return;

    const deltaMs = Math.min(100, Math.max(0, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;
    this.elapsedMs += deltaMs;

    this.syncPlayers(deltaMs);
    this.updateAnimatedProps(deltaMs);
    this.creatureManager.update(this.elapsedMs);
    this.updateCamera(deltaMs);

    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);

    // Sample stats immediately after render so WebGLRenderer.info reflects this frame
    this.framesSinceSample += 1;
    const sampleElapsed = nowMs - this.sampleStartMs;
    if (sampleElapsed >= 250) {
      this.currentFps = Math.round((this.framesSinceSample * 1000) / sampleElapsed);
      this.framesSinceSample = 0;
      this.sampleStartMs = nowMs;

      const pos = this.localMovement.getPosition();
      this.lastStats = {
        fps: this.currentFps,
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        quality: this.quality,
        dpr: this.renderer.getPixelRatio(),
        shadowsEnabled: this.renderer.shadowMap.enabled,
        playerPx: { x: pos.x, y: pos.y },
        blockedReason: this.lastBlockedReason,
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
    const aspect = width / height;

    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.cameraDistance = computeCameraDistance(aspect, CAMERA_BASE_DISTANCE);
    this.applyCameraTransform();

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
    this.resizeObserver?.disconnect();
    this.inputState.clear();

    this.creatureManager.dispose();

    for (const visual of this.playerVisuals.values()) {
      visual.label.element.remove();
      visual.root.removeFromParent();
    }
    this.playerVisuals.clear();

    if (this.lockBadgeObject) {
      this.lockBadgeObject.element.remove();
      this.lockBadgeObject.removeFromParent();
      this.lockBadgeObject = null;
    }

    for (const geom of this.ownedGeometries) {
      geom.dispose();
    }
    this.ownedGeometries.length = 0;

    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials.length = 0;

    for (const tex of this.ownedTextures) {
      tex.dispose();
    }
    this.ownedTextures.length = 0;

    this.renderer.dispose();
    this.renderer.domElement.remove();
    this.labelRenderer.domElement.remove();

    if (typeof window !== "undefined") {
      delete window.__ARENA3D_STATS__;
    }
  }
}
