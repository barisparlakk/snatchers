import * as THREE from "three";
import {
  CSS2DObject,
  CSS2DRenderer,
} from "three/examples/jsm/renderers/CSS2DRenderer.js";
import {
  MUTATIONS,
  RARITY_BY_ID,
  SPECIES,
  type RarityId,
} from "shared";
import { DEPOT_COLORS, RENDER_FONT_FAMILY } from "@/game/render/palette";
import {
  CreatureBillboardBatch3D,
  loadCreatureAtlas3D,
  type CreatureAtlas3D,
  type CreatureBatchEntry,
} from "@/game/render3d/creatureVisual3d";
import {
  computeShowcaseCameraPose,
  detectReducedMotion,
} from "@/game/render3d/shaders/creatureShaderConfig";

export interface Creatures3DStats {
  readonly fps: number;
  readonly calls: number;
  readonly triangles: number;
  readonly creatureCount: number;
  readonly rarity: RarityId;
  readonly reducedMotion: boolean;
  readonly carried: boolean;
}

export interface Creatures3DStageOptions {
  readonly initialRarity: RarityId;
  readonly reducedMotionOverride?: boolean;
  readonly initialCarried?: boolean;
  readonly onStats?: (stats: Creatures3DStats) => void;
}

declare global {
  interface Window {
    __CREATURES3D_STATS__?: Creatures3DStats;
  }
}

const COL_SPACING = 1.62;
const ROW_SPACING = 1.92;
const CREATURE_SCALE = 1.24;
const STAGE_DECK_WIDTH = 22.4;
const STAGE_DECK_DEPTH = 9.8;

/**
 * Generates a matte dark asphalt deck texture with crisp painted depot yard lines
 * framing the 12 species columns and 4 mutation lanes.
 */
function createStageDeckTexture(anisotropy = 4): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not acquire 2D canvas context for creatures3d deck texture");
  }

  // Dark matte asphalt bay fill
  ctx.fillStyle = DEPOT_COLORS.asphaltHex;
  ctx.fillRect(0, 0, w, h);

  // Subtle perimeter frame in yard line color
  ctx.strokeStyle = DEPOT_COLORS.yardLineHex;
  ctx.lineWidth = 4;
  ctx.strokeRect(14, 14, w - 28, h - 28);

  // Map scene X/Z coordinates to canvas U/V so lane marks line up exactly under creatures
  const xToPx = (x: number) => ((x + STAGE_DECK_WIDTH / 2) / STAGE_DECK_WIDTH) * w;
  const zToPx = (z: number) => ((z + STAGE_DECK_DEPTH / 2) / STAGE_DECK_DEPTH) * h;

  // Horizontal mutation lane guide rules
  ctx.strokeStyle = "rgba(58, 56, 88, 0.72)";
  ctx.lineWidth = 2;
  for (let row = 0; row <= MUTATIONS.length; row += 1) {
    const z = (row - MUTATIONS.length / 2) * ROW_SPACING;
    const py = zToPx(z);
    ctx.beginPath();
    ctx.moveTo(28, py);
    ctx.lineTo(w - 28, py);
    ctx.stroke();
  }

  // Vertical species bay dividers
  ctx.strokeStyle = "rgba(58, 56, 88, 0.42)";
  ctx.lineWidth = 1.5;
  for (let col = 0; col <= SPECIES.length; col += 1) {
    const x = (col - SPECIES.length / 2) * COL_SPACING;
    const px = xToPx(x);
    ctx.beginPath();
    ctx.moveTo(px, zToPx(-2 * ROW_SPACING));
    ctx.lineTo(px, zToPx(2 * ROW_SPACING));
    ctx.stroke();
  }

  // Subtle sodium bay alignment ticks along the front apron
  ctx.fillStyle = "rgba(255, 178, 63, 0.48)";
  for (let col = 0; col < SPECIES.length; col += 1) {
    const x = (col - (SPECIES.length - 1) / 2) * COL_SPACING;
    const px = xToPx(x);
    const py = zToPx(2 * ROW_SPACING) + 8;
    ctx.fillRect(px - 8, py, 16, 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createStageLabelElement(text: string, variant: "species" | "mutation"): HTMLDivElement {
  const wrapper = document.createElement("div");
  wrapper.className = "creatures3d-label-anchor";

  const pill = document.createElement("span");
  pill.className =
    variant === "species"
      ? "creatures3d-label creatures3d-label--species"
      : "creatures3d-label creatures3d-label--mutation";
  pill.style.fontFamily = RENDER_FONT_FAMILY;
  pill.style.color = variant === "species" ? DEPOT_COLORS.chalkHex : DEPOT_COLORS.chalkMutedHex;
  pill.textContent = text;
  wrapper.appendChild(pill);
  return wrapper;
}

/**
 * Self-contained Three.js inspection stage for `/dev/creatures3d`.
 * Renders all 12 species × 4 mutations (48 creatures) via `CreatureBillboardBatch3D`
 * under one warm sodium key light on a dark ink stage, with slow camera orbit
 * (static under `prefers-reduced-motion`) and full GPU resource disposal.
 */
export class Creatures3DStage {
  private readonly container: HTMLElement;
  private readonly onStats?: (stats: Creatures3DStats) => void;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer: CSS2DRenderer;

  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly labelObjects: CSS2DObject[] = [];

  private atlas: CreatureAtlas3D | null = null;
  private batch: CreatureBillboardBatch3D | null = null;

  private currentRarity: RarityId;
  private carried: boolean;
  private reducedMotion: boolean;
  private reducedMotionOverride: boolean | undefined;
  private reducedMotionQuery: MediaQueryList | null = null;

  private elapsedSec = 0;
  private lastFrameMs = 0;
  private rafId: number | null = null;
  private framesSinceSample = 0;
  private sampleStartMs = 0;
  private currentFps = 60;
  private disposed = false;

  private readonly resizeObserver: ResizeObserver | null;
  private readonly handleWindowResizeBound: () => void;
  private readonly handleMotionPrefChangeBound: (e: MediaQueryListEvent) => void;

  constructor(container: HTMLElement, options: Creatures3DStageOptions) {
    this.container = container;
    this.onStats = options.onStats;
    this.currentRarity = options.initialRarity;
    this.carried = Boolean(options.initialCarried);
    this.reducedMotionOverride = options.reducedMotionOverride;
    this.reducedMotion =
      options.reducedMotionOverride !== undefined
        ? options.reducedMotionOverride
        : detectReducedMotion();

    const width = Math.max(1, container.clientWidth || window.innerWidth);
    const height = Math.max(1, container.clientHeight || window.innerHeight);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    // Dark ink stage atmosphere
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(DEPOT_COLORS.ink);
    this.scene.fog = new THREE.Fog(DEPOT_COLORS.ink, 36, 78);

    this.camera = new THREE.PerspectiveCamera(38, width / height, 0.5, 120);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(width, height);
    this.labelRenderer.domElement.style.position = "absolute";
    this.labelRenderer.domElement.style.inset = "0";
    this.labelRenderer.domElement.style.pointerEvents = "none";
    this.labelRenderer.domElement.style.overflow = "hidden";
    container.appendChild(this.labelRenderer.domElement);

    this.buildLighting();
    this.buildStageDeck(dpr > 1 ? 4 : 2);
    this.buildStageLabels();
    this.applyCameraPose(width / height);

    this.handleWindowResizeBound = () => this.handleResize();
    window.addEventListener("resize", this.handleWindowResizeBound);

    this.resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => this.handleResize())
        : null;
    this.resizeObserver?.observe(container);

    this.handleMotionPrefChangeBound = (event: MediaQueryListEvent) => {
      if (this.reducedMotionOverride !== undefined) return;
      this.setReducedMotion(event.matches);
    };
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotionQuery.addEventListener("change", this.handleMotionPrefChangeBound);
    }

    void this.loadCreatures(dpr);

    const now = performance.now();
    this.lastFrameMs = now;
    this.sampleStartMs = now;
    this.rafId = window.requestAnimationFrame(this.tick);
  }

  private buildLighting(): void {
    // Cool night-shift ambient fill so dark asphalt keeps its depot slate hue
    const hemi = new THREE.HemisphereLight(0x6c6998, DEPOT_COLORS.ink, 1.05);
    this.scene.add(hemi);

    // One warm sodium key light casting a pool across the specimen inspection bay
    const keyLight = new THREE.DirectionalLight(DEPOT_COLORS.sodium, 1.25);
    keyLight.position.set(5.5, 15, 7.5);
    keyLight.target.position.set(0, 0, 0);
    this.scene.add(keyLight);
    this.scene.add(keyLight.target);
  }

  private buildStageDeck(anisotropy: number): void {
    const deckTex = createStageDeckTexture(anisotropy);
    this.ownedTextures.push(deckTex);

    const deckGeo = new THREE.PlaneGeometry(STAGE_DECK_WIDTH, STAGE_DECK_DEPTH);
    deckGeo.rotateX(-Math.PI / 2);
    const deckMat = new THREE.MeshStandardMaterial({
      map: deckTex,
      roughness: 0.92,
      metalness: 0.04,
    });
    this.ownedGeometries.push(deckGeo);
    this.ownedMaterials.push(deckMat);

    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.name = "specimen-bay-deck";
    deckMesh.position.y = 0;
    this.scene.add(deckMesh);
  }

  private buildStageLabels(): void {
    // 12 species column labels along the front apron
    for (let col = 0; col < SPECIES.length; col += 1) {
      const species = SPECIES[col];
      const x = (col - (SPECIES.length - 1) / 2) * COL_SPACING;
      const el = createStageLabelElement(species.name, "species");
      const label = new CSS2DObject(el);
      label.position.set(x, 0.06, 2 * ROW_SPACING + 0.62);
      this.scene.add(label);
      this.labelObjects.push(label);
    }

    // 4 mutation row labels along the left apron
    for (let row = 0; row < MUTATIONS.length; row += 1) {
      const mutation = MUTATIONS[row];
      const z = (row - (MUTATIONS.length - 1) / 2) * ROW_SPACING;
      const el = createStageLabelElement(mutation.name, "mutation");
      const label = new CSS2DObject(el);
      label.position.set(-(SPECIES.length / 2) * COL_SPACING - 0.78, 0.22, z);
      this.scene.add(label);
      this.labelObjects.push(label);
    }
  }

  private async loadCreatures(dpr: number): Promise<void> {
    try {
      const loadedAtlas = await loadCreatureAtlas3D("/creatures");
      if (this.disposed) {
        loadedAtlas.dispose();
        return;
      }

      this.atlas = loadedAtlas;
      const entries: CreatureBatchEntry[] = [];

      for (let row = 0; row < MUTATIONS.length; row += 1) {
        const mutation = MUTATIONS[row];
        const z = (row - (MUTATIONS.length - 1) / 2) * ROW_SPACING;
        for (let col = 0; col < SPECIES.length; col += 1) {
          const species = SPECIES[col];
          const x = (col - (SPECIES.length - 1) / 2) * COL_SPACING;
          entries.push({
            id: `show-${species.key}-${mutation.key}`,
            speciesId: species.id,
            rarity: this.currentRarity,
            mutation: mutation.id,
            x,
            y: 0.02,
            z,
            scale: CREATURE_SCALE,
            phaseOffsetSec: col * 0.42 + row * 0.95,
            motionMode: "idle",
          });
        }
      }

      this.batch = new CreatureBillboardBatch3D(loadedAtlas, entries, {
        compactBeam: true,
        reducedMotion: this.reducedMotion,
        pixelRatio: dpr,
      });
      this.batch.setCarriedAll(this.carried);
      this.scene.add(this.batch.root);
    } catch {
      // Ignore interrupted fetch during unmount
    }
  }

  private applyCameraPose(aspect: number): void {
    const pose = computeShowcaseCameraPose(this.elapsedSec, aspect, this.reducedMotion);
    this.camera.position.set(pose.x, pose.y, pose.z);
    this.camera.lookAt(pose.lookAtX, pose.lookAtY, pose.lookAtZ);
  }

  public setRarity(rarity: RarityId): void {
    if (this.disposed) return;
    if (!(rarity in RARITY_BY_ID)) return;
    this.currentRarity = rarity;
    this.batch?.setRarityAll(rarity);
  }

  public setCarried(carried: boolean): void {
    if (this.disposed) return;
    this.carried = carried;
    this.batch?.setCarriedAll(carried);
  }

  public setReducedMotion(reduced: boolean, isExplicitOverride = false): void {
    if (this.disposed) return;
    if (isExplicitOverride) {
      this.reducedMotionOverride = reduced;
    }
    this.reducedMotion = reduced;
    this.batch?.setReducedMotion(reduced);
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.applyCameraPose(width / height);
  }

  public handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    const aspect = width / height;

    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.applyCameraPose(aspect);

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.labelRenderer.setSize(width, height);
    this.batch?.setPixelRatio(dpr);
  }

  private readonly tick = (nowMs: number): void => {
    if (this.disposed) return;

    const dtMs = Math.min(100, Math.max(0, nowMs - this.lastFrameMs));
    this.lastFrameMs = nowMs;

    if (!this.reducedMotion) {
      this.elapsedSec += dtMs / 1000;
    }

    const width = Math.max(1, this.container.clientWidth || window.innerWidth);
    const height = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.applyCameraPose(width / height);
    this.batch?.update(dtMs);

    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);

    this.framesSinceSample += 1;
    const sampleElapsed = nowMs - this.sampleStartMs;
    if (sampleElapsed >= 250) {
      this.currentFps = Math.round((this.framesSinceSample * 1000) / sampleElapsed);
      this.framesSinceSample = 0;
      this.sampleStartMs = nowMs;

      const stats: Creatures3DStats = {
        fps: this.currentFps,
        calls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        creatureCount: SPECIES.length * MUTATIONS.length,
        rarity: this.currentRarity,
        reducedMotion: this.reducedMotion,
        carried: this.carried,
      };
      window.__CREATURES3D_STATS__ = stats;
      this.onStats?.(stats);
    }

    this.rafId = window.requestAnimationFrame(this.tick);
  };

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    window.removeEventListener("resize", this.handleWindowResizeBound);
    this.resizeObserver?.disconnect();
    this.reducedMotionQuery?.removeEventListener("change", this.handleMotionPrefChangeBound);
    this.reducedMotionQuery = null;

    this.batch?.dispose();
    this.batch = null;
    this.atlas?.dispose();
    this.atlas = null;

    for (const label of this.labelObjects) {
      label.element.remove();
      label.removeFromParent();
    }
    this.labelObjects.length = 0;

    for (const geo of this.ownedGeometries) {
      geo.dispose();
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
  }
}
