import * as THREE from "three";
import {
  SPECIES_BY_ID,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import { createGroundShadowTexture } from "./textures";
import {
  createCreatureBillboardGeometry,
  createCreatureBillboardMaterial,
} from "./shaders/creatureBillboardShader";
import {
  computeAtlasFrameRect,
  computeCreatureMotionFrame,
  detectReducedMotion,
  getMutationUniformParams,
  getRarityUniformParams,
  type AtlasUvRect,
  type CreatureMotionMode3D,
} from "./shaders/creatureShaderConfig";
import {
  createLegendaryBeamGeometry,
  createLegendaryBeamMaterial,
  createRarityAuraGeometry,
  createRarityAuraMaterial,
  createRarityRingGeometry,
} from "./shaders/rarityEffects3d";
import { RarityParticleSystem3D } from "./shaders/rarityParticles3d";

interface AtlasFrameEntry {
  readonly frame: {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
  };
}

interface CreatureAtlasJson {
  readonly frames: Readonly<Record<string, AtlasFrameEntry>>;
  readonly meta: {
    readonly size: { readonly w: number; readonly h: number };
  };
}

export interface CreatureAtlas3D {
  readonly texture: THREE.Texture;
  readonly frameRects: ReadonlyMap<SpeciesId, AtlasUvRect>;
  dispose(): void;
}

export interface CreatureSharedAssets3D {
  readonly atlas: CreatureAtlas3D;
  readonly billboardGeometry: THREE.PlaneGeometry;
  readonly auraGeometry: THREE.PlaneGeometry;
  readonly shadowGeometry: THREE.PlaneGeometry;
  readonly shadowMaterial: THREE.MeshBasicMaterial;
  readonly ringGeometry: THREE.RingGeometry;
  readonly beamGeometry: THREE.CylinderGeometry;
  readonly compactBeamGeometry: THREE.CylinderGeometry;
  readonly beamMaterial: THREE.MeshBasicMaterial;
  dispose(): void;
}

export interface CreateCreatureVisual3DOptions {
  readonly speciesId: SpeciesId;
  readonly rarity: RarityId;
  readonly mutation: MutationId;
  /** World-unit height/width of the creature billboard (default: 1.25). */
  readonly scale?: number;
  /** Base motion mode when not carried (default: "idle"). */
  readonly motionMode?: CreatureMotionMode3D;
  /** Phase offset in seconds to desync neighboring creatures. */
  readonly phaseOffsetSec?: number;
  /** Compact beam height for tight stages (default: false). */
  readonly compactBeam?: boolean;
  /** Override reduced motion (defaults to `prefers-reduced-motion: reduce`). */
  readonly reducedMotion?: boolean;
  /** Optional shared geometry/texture pool owned by caller (not disposed by this visual). */
  readonly sharedAssets?: CreatureSharedAssets3D;
  /** Optional shared particle system owned by caller (not disposed by this visual). */
  readonly particleSystem?: RarityParticleSystem3D;
  /** Optional stable emitter id for shared particle registration. */
  readonly emitterId?: string;
}

export interface CreatureVisual3DHandle {
  readonly object3d: THREE.Group;
  readonly speciesId: SpeciesId;
  readonly rarity: RarityId;
  readonly mutation: MutationId;
  readonly carried: boolean;
  update(dtMs: number, camera?: THREE.Camera): void;
  setCarried(carried: boolean): void;
  setMotionMode(mode: CreatureMotionMode3D): void;
  setRarity(rarity: RarityId): void;
  setMutation(mutation: MutationId): void;
  setReducedMotion(reduced: boolean): void;
  dispose(): void;
}

let nextStandaloneEmitterSeq = 1;

/**
 * Loads `/creatures/creatures.json` + `/creatures/creatures.png` once and extracts
 * padded WebGL UV rectangles for all 12 species in `SPECIES_BY_ID`.
 */
export async function loadCreatureAtlas3D(
  basePath = "/creatures",
): Promise<CreatureAtlas3D> {
  const normalizedBase = basePath.replace(/\/+$/, "");
  const response = await fetch(`${normalizedBase}/creatures.json`);
  if (!response.ok) {
    throw new Error(`Failed to load creature atlas metadata (${response.status})`);
  }
  const atlasJson = (await response.json()) as CreatureAtlasJson;

  const loader = new THREE.TextureLoader();
  const texture = await loader.loadAsync(`${normalizedBase}/creatures.png`);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;

  const frameRects = new Map<SpeciesId, AtlasUvRect>();
  for (const species of Object.values(SPECIES_BY_ID)) {
    const entry = atlasJson.frames[species.key];
    if (!entry) continue;
    frameRects.set(
      species.id,
      computeAtlasFrameRect(entry.frame, atlasJson.meta.size),
    );
  }

  let disposed = false;
  return {
    texture,
    frameRects,
    dispose() {
      if (disposed) return;
      disposed = true;
      texture.dispose();
    },
  };
}

/**
 * Creates a reusable pool of shared geometries, procedural textures, and materials
 * for spawning multiple 3D creature visuals without duplicating GPU buffers.
 */
export function createCreatureSharedAssets3D(
  atlas: CreatureAtlas3D,
): CreatureSharedAssets3D {
  const billboardGeometry = createCreatureBillboardGeometry();
  const auraGeometry = createRarityAuraGeometry();

  const shadowTexture = createGroundShadowTexture();
  const shadowGeometry = new THREE.PlaneGeometry(0.95, 0.95);
  shadowGeometry.rotateX(-Math.PI / 2);
  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    depthWrite: false,
  });

  const ringGeometry = createRarityRingGeometry();
  const beamGeometry = createLegendaryBeamGeometry(false);
  const compactBeamGeometry = createLegendaryBeamGeometry(true);
  const { material: beamMaterial, ownedTexture: beamTexture } = createLegendaryBeamMaterial();

  let disposed = false;
  return {
    atlas,
    billboardGeometry,
    auraGeometry,
    shadowGeometry,
    shadowMaterial,
    ringGeometry,
    beamGeometry,
    compactBeamGeometry,
    beamMaterial,
    dispose() {
      if (disposed) return;
      disposed = true;
      billboardGeometry.dispose();
      auraGeometry.dispose();
      shadowGeometry.dispose();
      shadowMaterial.dispose();
      shadowTexture.dispose();
      ringGeometry.dispose();
      beamGeometry.dispose();
      compactBeamGeometry.dispose();
      beamMaterial.dispose();
      beamTexture?.dispose();
    },
  };
}

function createPlaceholderTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a 3D creature visual combining:
 * - Camera-facing alpha-tested billboard with shared mutation shader (none/gold/diamond/rainbow)
 * - Rarity silhouette rim glow + additive aura halo + floor ring + Legendary vertical beam
 * - Shared particle registration (Epic orbiting particles, Legendary sparkles)
 * - Grounded squash-and-stretch idle bob, belt rock, and `setCarried(true)` wobble
 * - Full `prefers-reduced-motion` support and GPU resource disposal
 */
export function createCreatureVisual3D(
  options: CreateCreatureVisual3DOptions,
): CreatureVisual3DHandle {
  const speciesId = options.speciesId;
  const baseScale = options.scale ?? 1.25;
  const phaseOffsetSec = options.phaseOffsetSec ?? 0;
  const compactBeam = options.compactBeam ?? false;
  const emitterId = options.emitterId ?? `creature-3d-${nextStandaloneEmitterSeq++}`;

  let currentRarity: RarityId = options.rarity;
  let currentMutation: MutationId = options.mutation;
  let baseMotionMode: CreatureMotionMode3D = options.motionMode ?? "idle";
  let isCarried = false;
  let reducedMotion = options.reducedMotion ?? detectReducedMotion();
  let elapsedSec = 0;
  let disposed = false;

  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedMaterials: THREE.Material[] = [];
  const ownedTextures: THREE.Texture[] = [];

  let ownedAtlas: CreatureAtlas3D | null = null;
  let placeholderTexture: THREE.Texture | null = null;

  const shared = options.sharedAssets;
  const externalParticleSystem = options.particleSystem ?? null;

  // Build or reuse geometries & materials
  const billboardGeometry = shared
    ? shared.billboardGeometry
    : (() => {
        const g = createCreatureBillboardGeometry();
        ownedGeometries.push(g);
        return g;
      })();

  const auraGeometry = shared
    ? shared.auraGeometry
    : (() => {
        const g = createRarityAuraGeometry();
        ownedGeometries.push(g);
        return g;
      })();

  const shadowGeometry = shared
    ? shared.shadowGeometry
    : (() => {
        const g = new THREE.PlaneGeometry(0.95, 0.95);
        g.rotateX(-Math.PI / 2);
        ownedGeometries.push(g);
        return g;
      })();

  const shadowMaterial = shared
    ? shared.shadowMaterial
    : (() => {
        const tex = createGroundShadowTexture();
        ownedTextures.push(tex);
        const m = new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
        });
        ownedMaterials.push(m);
        return m;
      })();

  const ringGeometry = shared
    ? shared.ringGeometry
    : (() => {
        const g = createRarityRingGeometry();
        ownedGeometries.push(g);
        return g;
      })();

  const beamGeometry = shared
    ? compactBeam
      ? shared.compactBeamGeometry
      : shared.beamGeometry
    : (() => {
        const g = createLegendaryBeamGeometry(compactBeam);
        ownedGeometries.push(g);
        return g;
      })();

  const beamMaterial = shared
    ? shared.beamMaterial
    : (() => {
        const created = createLegendaryBeamMaterial();
        ownedMaterials.push(created.material);
        if (created.ownedTexture) {
          ownedTextures.push(created.ownedTexture);
        }
        return created.material;
      })();

  const initialTexture =
    shared?.atlas.texture ??
    (() => {
      placeholderTexture = createPlaceholderTexture();
      ownedTextures.push(placeholderTexture);
      return placeholderTexture;
    })();

  const initialRect: AtlasUvRect = shared?.atlas.frameRects.get(speciesId) ?? {
    u0: 0,
    v0: 0,
    uSpan: 1,
    vSpan: 1,
  };

  const object3d = new THREE.Group();
  object3d.name = `creature-3d-${SPECIES_BY_ID[speciesId].key}`;

  // Contact shadow disc
  const shadowMesh = new THREE.Mesh(shadowGeometry, shadowMaterial);
  shadowMesh.position.y = 0.012;
  shadowMesh.scale.setScalar(baseScale * 0.68);
  object3d.add(shadowMesh);

  // Additive rarity aura billboard behind the sprite
  const rarityParams = getRarityUniformParams(currentRarity);
  const auraMaterial = createRarityAuraMaterial({
    instanced: false,
    colorHex: rarityParams.rimColorHex,
    alpha: rarityParams.auraAlpha,
    scale: baseScale * rarityParams.auraScale,
    phaseOffsetSec,
    reducedMotion,
  });
  ownedMaterials.push(auraMaterial);
  const auraMesh = new THREE.Mesh(auraGeometry, auraMaterial);
  auraMesh.position.y = baseScale * 0.5;
  auraMesh.visible = rarityParams.hasGlow;
  object3d.add(auraMesh);

  // Main alpha-tested camera-facing creature billboard
  const billboardMaterial = createCreatureBillboardMaterial({
    atlasTexture: initialTexture,
    instanced: false,
    mutation: currentMutation,
    rarity: currentRarity,
    atlasRect: initialRect,
    scaleX: baseScale,
    scaleY: baseScale,
    rollRad: 0,
    phaseOffsetSec,
    reducedMotion,
  });
  ownedMaterials.push(billboardMaterial);
  const billboardMesh = new THREE.Mesh(billboardGeometry, billboardMaterial);
  billboardMesh.visible = Boolean(shared);
  object3d.add(billboardMesh);

  // Additive rarity floor ring (Rare / Epic / Legendary)
  const ringMaterial = new THREE.MeshBasicMaterial({
    color: rarityParams.hasGlow ? rarityParams.rimColorHex : 0xffffff,
    transparent: true,
    opacity: rarityParams.ringAlpha,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  ownedMaterials.push(ringMaterial);
  const ringMesh = new THREE.Mesh(ringGeometry, ringMaterial);
  ringMesh.position.y = 0.025;
  ringMesh.scale.setScalar(baseScale * 0.72);
  ringMesh.visible = rarityParams.hasGlow;
  object3d.add(ringMesh);

  // Additive Legendary vertical light beam
  const beamMesh = new THREE.Mesh(beamGeometry, beamMaterial);
  beamMesh.position.y = 0.02;
  beamMesh.visible = rarityParams.hasBeam;
  object3d.add(beamMesh);

  const worldPosTmp = new THREE.Vector3();

  const syncParticleRegistration = () => {
    if (!externalParticleSystem || disposed) return;
    const params = getRarityUniformParams(currentRarity);
    if (!params.hasParticles) {
      externalParticleSystem.unregisterEmitter(emitterId);
      return;
    }
    object3d.getWorldPosition(worldPosTmp);
    externalParticleSystem.registerEmitter({
      id: emitterId,
      rarity: currentRarity,
      x: worldPosTmp.x,
      y: worldPosTmp.y,
      z: worldPosTmp.z,
      scale: baseScale,
      phaseOffsetSec,
    });
  };

  const applyRarityState = () => {
    const params = getRarityUniformParams(currentRarity);
    const rimVec = billboardMaterial.uniforms.uRimColor.value as THREE.Vector3;
    rimVec.set(params.rimColor.r, params.rimColor.g, params.rimColor.b);
    billboardMaterial.uniforms.uRimStrength.value = params.rimStrength;

    const auraColor = new THREE.Color(params.rimColorHex);
    const auraVec = auraMaterial.uniforms.uAuraColor.value as THREE.Vector3;
    auraVec.set(auraColor.r, auraColor.g, auraColor.b);
    auraMaterial.uniforms.uAuraAlpha.value = params.auraAlpha;
    auraMaterial.uniforms.uAuraScale.value = baseScale * params.auraScale;
    auraMesh.visible = params.hasGlow;

    ringMaterial.color.setHex(params.hasGlow ? params.rimColorHex : 0xffffff);
    ringMaterial.opacity = params.ringAlpha;
    ringMesh.visible = params.hasGlow;

    beamMesh.visible = params.hasBeam;
    syncParticleRegistration();
  };

  const applyMutationState = () => {
    const params = getMutationUniformParams(currentMutation);
    billboardMaterial.uniforms.uMutation.value = params.uMutation;
  };

  const applyReducedMotionState = () => {
    const flag = reducedMotion ? 1.0 : 0.0;
    billboardMaterial.uniforms.uReducedMotion.value = flag;
    auraMaterial.uniforms.uReducedMotion.value = flag;
  };

  // Auto-load atlas when invoked standalone without `sharedAssets`
  if (!shared) {
    void loadCreatureAtlas3D()
      .then((loadedAtlas) => {
        if (disposed) {
          loadedAtlas.dispose();
          return;
        }
        ownedAtlas = loadedAtlas;
        const rect = loadedAtlas.frameRects.get(speciesId);
        billboardMaterial.uniforms.uAtlas.value = loadedAtlas.texture;
        if (rect) {
          const rectUniform = billboardMaterial.uniforms.uAtlasRect.value as THREE.Vector4;
          rectUniform.set(rect.u0, rect.v0, rect.uSpan, rect.vSpan);
        }
        billboardMesh.visible = true;
      })
      .catch(() => {
        // Ignore cancelled load on unmount
      });
  }

  syncParticleRegistration();

  const update = (dtMs: number, camera?: THREE.Camera) => {
    void camera;
    if (disposed) return;
    const safeDtSec = Math.min(0.1, Math.max(0, dtMs / 1000));
    elapsedSec += safeDtSec;

    const shaderTime = reducedMotion ? 0 : elapsedSec;
    billboardMaterial.uniforms.uTime.value = shaderTime;
    auraMaterial.uniforms.uTime.value = shaderTime;

    const effectiveMode: CreatureMotionMode3D = isCarried ? "carry" : baseMotionMode;
    const motion = computeCreatureMotionFrame(
      effectiveMode,
      elapsedSec,
      phaseOffsetSec,
      reducedMotion,
    );

    const hopY = motion.offsetY * baseScale;
    billboardMesh.position.y = hopY;
    const scaleRoll = billboardMaterial.uniforms.uScaleRoll.value as THREE.Vector3;
    scaleRoll.set(baseScale * motion.scaleX, baseScale * motion.scaleY, motion.rollRad);

    auraMesh.position.y = hopY + baseScale * 0.5;
    shadowMesh.scale.setScalar(baseScale * (0.68 - motion.offsetY * 0.45));

    if (beamMesh.visible) {
      if (reducedMotion) {
        beamMesh.scale.set(1, 1, 1);
      } else {
        const pulse = 0.93 + Math.sin(elapsedSec * 3.8 + phaseOffsetSec) * 0.09;
        beamMesh.scale.set(pulse, 1, pulse);
        beamMesh.rotation.y = elapsedSec * 0.75 + phaseOffsetSec;
      }
    }

    if (ringMesh.visible) {
      if (reducedMotion) {
        ringMesh.scale.setScalar(baseScale * 0.72);
      } else {
        const pulse = currentRarity === 3 ? 0.07 : 0.035;
        const ringScale = 1 + Math.sin(elapsedSec * 3.2 + phaseOffsetSec) * pulse;
        ringMesh.scale.setScalar(baseScale * 0.72 * ringScale);
      }
    }

    if (externalParticleSystem && getRarityUniformParams(currentRarity).hasParticles) {
      object3d.getWorldPosition(worldPosTmp);
      externalParticleSystem.updateEmitterPosition(
        emitterId,
        worldPosTmp.x,
        worldPosTmp.y,
        worldPosTmp.z,
      );
    }
  };

  return {
    object3d,
    speciesId,
    get rarity() {
      return currentRarity;
    },
    get mutation() {
      return currentMutation;
    },
    get carried() {
      return isCarried;
    },
    update,
    setCarried(carried: boolean) {
      isCarried = carried;
    },
    setMotionMode(mode: CreatureMotionMode3D) {
      baseMotionMode = mode;
    },
    setRarity(rarity: RarityId) {
      if (rarity === currentRarity) return;
      currentRarity = rarity;
      applyRarityState();
    },
    setMutation(mutation: MutationId) {
      if (mutation === currentMutation) return;
      currentMutation = mutation;
      applyMutationState();
    },
    setReducedMotion(reduced: boolean) {
      if (reduced === reducedMotion) return;
      reducedMotion = reduced;
      applyReducedMotionState();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      externalParticleSystem?.unregisterEmitter(emitterId);
      object3d.removeFromParent();
      for (const mat of ownedMaterials) {
        mat.dispose();
      }
      ownedMaterials.length = 0;
      for (const geo of ownedGeometries) {
        geo.dispose();
      }
      ownedGeometries.length = 0;
      for (const tex of ownedTextures) {
        tex.dispose();
      }
      ownedTextures.length = 0;
      ownedAtlas?.dispose();
      ownedAtlas = null;
    },
  };
}

export interface CreatureBatchEntry {
  readonly id: string;
  readonly speciesId: SpeciesId;
  readonly rarity: RarityId;
  readonly mutation: MutationId;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale?: number;
  readonly phaseOffsetSec?: number;
  readonly motionMode?: CreatureMotionMode3D;
}

export interface CreatureBillboardBatch3DOptions {
  readonly compactBeam?: boolean;
  readonly reducedMotion?: boolean;
  readonly pixelRatio?: number;
}

/**
 * Instanced batch renderer for displaying many 3D creatures (e.g. 48 creatures in `/dev/creatures3d`)
 * in a handful of draw calls (1 draw call per material group: billboards, shadows, auras, rings,
 * legendary beams, and 1 shared `THREE.Points` particle system).
 */
export class CreatureBillboardBatch3D {
  public readonly root = new THREE.Group();

  private readonly entries: {
    id: string;
    speciesId: SpeciesId;
    rarity: RarityId;
    mutation: MutationId;
    x: number;
    y: number;
    z: number;
    scale: number;
    phaseOffsetSec: number;
    motionMode: CreatureMotionMode3D;
  }[];

  private readonly billboardMesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly shadowMesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly auraMesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly ringMesh: THREE.InstancedMesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private readonly beamMesh: THREE.InstancedMesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly particleSystem: RarityParticleSystem3D;

  private readonly aMutationAttr: THREE.InstancedBufferAttribute;
  private readonly aRimColorAttr: THREE.InstancedBufferAttribute;
  private readonly aRimStrengthAttr: THREE.InstancedBufferAttribute;
  private readonly aScaleRollAttr: THREE.InstancedBufferAttribute;

  private readonly aAuraColorAttr: THREE.InstancedBufferAttribute;
  private readonly aAuraAlphaAttr: THREE.InstancedBufferAttribute;
  private readonly aAuraScaleAttr: THREE.InstancedBufferAttribute;

  private readonly shadowTexture: THREE.Texture;
  private readonly beamTexture: THREE.Texture | null;

  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  private reducedMotion: boolean;
  private carriedAll = false;
  private elapsedSec = 0;
  private disposed = false;

  constructor(
    atlas: CreatureAtlas3D,
    entries: readonly CreatureBatchEntry[],
    options: CreatureBillboardBatch3DOptions = {},
  ) {
    this.root.name = "creature-billboard-batch-3d";
    this.reducedMotion = options.reducedMotion ?? detectReducedMotion();
    this.entries = entries.map((e, index) => ({
      id: e.id,
      speciesId: e.speciesId,
      rarity: e.rarity,
      mutation: e.mutation,
      x: e.x,
      y: e.y,
      z: e.z,
      scale: e.scale ?? 1.2,
      phaseOffsetSec: e.phaseOffsetSec ?? index * 0.41,
      motionMode: e.motionMode ?? "idle",
    }));

    const count = Math.max(1, this.entries.length);

    // 1) Creature billboards (1 draw call for all 48 species × mutations)
    const billboardGeo = createCreatureBillboardGeometry();
    const atlasRects = new Float32Array(count * 4);
    const mutations = new Float32Array(count);
    const rimColors = new Float32Array(count * 3);
    const rimStrengths = new Float32Array(count);
    const phases = new Float32Array(count);
    const scaleRolls = new Float32Array(count * 3);

    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      const rect = atlas.frameRects.get(entry.speciesId) ?? {
        u0: 0,
        v0: 0,
        uSpan: 1,
        vSpan: 1,
      };
      atlasRects[i * 4] = rect.u0;
      atlasRects[i * 4 + 1] = rect.v0;
      atlasRects[i * 4 + 2] = rect.uSpan;
      atlasRects[i * 4 + 3] = rect.vSpan;
      phases[i] = entry.phaseOffsetSec;
    }

    billboardGeo.setAttribute("aAtlasRect", new THREE.InstancedBufferAttribute(atlasRects, 4));
    this.aMutationAttr = new THREE.InstancedBufferAttribute(mutations, 1);
    this.aRimColorAttr = new THREE.InstancedBufferAttribute(rimColors, 3);
    this.aRimStrengthAttr = new THREE.InstancedBufferAttribute(rimStrengths, 1);
    this.aScaleRollAttr = new THREE.InstancedBufferAttribute(scaleRolls, 3);
    this.aScaleRollAttr.setUsage(THREE.DynamicDrawUsage);

    billboardGeo.setAttribute("aMutation", this.aMutationAttr);
    billboardGeo.setAttribute("aRimColor", this.aRimColorAttr);
    billboardGeo.setAttribute("aRimStrength", this.aRimStrengthAttr);
    billboardGeo.setAttribute("aPhase", new THREE.InstancedBufferAttribute(phases, 1));
    billboardGeo.setAttribute("aScaleRoll", this.aScaleRollAttr);

    const billboardMat = createCreatureBillboardMaterial({
      atlasTexture: atlas.texture,
      instanced: true,
      reducedMotion: this.reducedMotion,
    });

    this.billboardMesh = new THREE.InstancedMesh(billboardGeo, billboardMat, count);
    this.billboardMesh.count = this.entries.length;
    this.billboardMesh.frustumCulled = false;
    this.billboardMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.billboardMesh);

    // 2) Contact shadows (1 draw call)
    this.shadowTexture = createGroundShadowTexture();
    const shadowGeo = new THREE.PlaneGeometry(0.95, 0.95);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.shadowTexture,
      transparent: true,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, count);
    this.shadowMesh.count = this.entries.length;
    this.shadowMesh.frustumCulled = false;
    this.shadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.shadowMesh);

    // 3) Additive rarity aura halos behind billboards (1 draw call when glowing, 0 for Common)
    const auraGeo = createRarityAuraGeometry();
    this.aAuraColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
    this.aAuraAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    this.aAuraScaleAttr = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    auraGeo.setAttribute("aAuraColor", this.aAuraColorAttr);
    auraGeo.setAttribute("aAuraAlpha", this.aAuraAlphaAttr);
    auraGeo.setAttribute("aAuraScale", this.aAuraScaleAttr);
    auraGeo.setAttribute("aPhase", new THREE.InstancedBufferAttribute(new Float32Array(phases), 1));

    const auraMat = createRarityAuraMaterial({
      instanced: true,
      reducedMotion: this.reducedMotion,
    });
    this.auraMesh = new THREE.InstancedMesh(auraGeo, auraMat, count);
    this.auraMesh.count = 0;
    this.auraMesh.frustumCulled = false;
    this.auraMesh.visible = false;
    this.auraMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.auraMesh);

    // 4) Additive rarity floor rings (1 draw call when glowing, 0 for Common)
    const ringGeo = createRarityRingGeometry();
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.ringMesh = new THREE.InstancedMesh(ringGeo, ringMat, count);
    this.ringMesh.count = 0;
    this.ringMesh.frustumCulled = false;
    this.ringMesh.visible = false;
    this.ringMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.ringMesh);

    // 5) Additive Legendary vertical light beams (1 draw call when Legendary, 0 otherwise)
    const isCompactBeam = options.compactBeam ?? true;
    const beamGeo = createLegendaryBeamGeometry(isCompactBeam);
    const { material: beamMat, ownedTexture: beamTex } = createLegendaryBeamMaterial(
      undefined,
      isCompactBeam ? 0.46 : 0.62,
    );
    this.beamTexture = beamTex;
    this.beamMesh = new THREE.InstancedMesh(beamGeo, beamMat, count);
    this.beamMesh.count = 0;
    this.beamMesh.frustumCulled = false;
    this.beamMesh.visible = false;
    this.beamMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.root.add(this.beamMesh);

    // 6) Shared `THREE.Points` particle system (1 draw call for all Epic/Legendary particles)
    this.particleSystem = new RarityParticleSystem3D(
      Math.max(256, this.entries.length * 6),
      options.pixelRatio ?? 1,
    );
    this.particleSystem.setReducedMotion(this.reducedMotion);
    this.root.add(this.particleSystem.points);

    this.syncVisualAttributes();
    this.update(0);
  }

  private syncVisualAttributes(): void {
    const mutArr = this.aMutationAttr.array as Float32Array;
    const rimColorArr = this.aRimColorAttr.array as Float32Array;
    const rimStrArr = this.aRimStrengthAttr.array as Float32Array;
    const auraColorArr = this.aAuraColorAttr.array as Float32Array;
    const auraAlphaArr = this.aAuraAlphaAttr.array as Float32Array;
    const auraScaleArr = this.aAuraScaleAttr.array as Float32Array;

    this.particleSystem.clearEmitters();
    let glowCount = 0;
    let beamCount = 0;

    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      const mutParams = getMutationUniformParams(entry.mutation);
      const rarityParams = getRarityUniformParams(entry.rarity);

      mutArr[i] = mutParams.uMutation;
      rimColorArr[i * 3] = rarityParams.rimColor.r;
      rimColorArr[i * 3 + 1] = rarityParams.rimColor.g;
      rimColorArr[i * 3 + 2] = rarityParams.rimColor.b;
      rimStrArr[i] = rarityParams.rimStrength;

      if (rarityParams.hasGlow) {
        this.tmpColor.setHex(rarityParams.rimColorHex);
        auraColorArr[glowCount * 3] = this.tmpColor.r;
        auraColorArr[glowCount * 3 + 1] = this.tmpColor.g;
        auraColorArr[glowCount * 3 + 2] = this.tmpColor.b;
        auraAlphaArr[glowCount] = rarityParams.auraAlpha;
        auraScaleArr[glowCount] = entry.scale * rarityParams.auraScale;

        this.ringMesh.setColorAt(glowCount, this.tmpColor);
        glowCount += 1;
      }

      if (rarityParams.hasBeam) {
        beamCount += 1;
      }

      if (rarityParams.hasParticles) {
        this.particleSystem.registerEmitter({
          id: entry.id,
          rarity: entry.rarity,
          x: entry.x,
          y: entry.y,
          z: entry.z,
          scale: entry.scale,
          phaseOffsetSec: entry.phaseOffsetSec,
        });
      }
    }

    this.aMutationAttr.needsUpdate = true;
    this.aRimColorAttr.needsUpdate = true;
    this.aRimStrengthAttr.needsUpdate = true;
    this.aAuraColorAttr.needsUpdate = true;
    this.aAuraAlphaAttr.needsUpdate = true;
    this.aAuraScaleAttr.needsUpdate = true;

    this.auraMesh.count = glowCount;
    this.auraMesh.visible = glowCount > 0;

    this.ringMesh.count = glowCount;
    this.ringMesh.visible = glowCount > 0;
    if (this.ringMesh.instanceColor) {
      this.ringMesh.instanceColor.needsUpdate = true;
    }

    this.beamMesh.count = beamCount;
    this.beamMesh.visible = beamCount > 0;
  }

  public setRarityAll(rarity: RarityId): void {
    if (this.disposed) return;
    for (const entry of this.entries) {
      entry.rarity = rarity;
    }
    this.syncVisualAttributes();
    this.update(0);
  }

  public setCarriedAll(carried: boolean): void {
    this.carriedAll = carried;
  }

  public setReducedMotion(reduced: boolean): void {
    if (this.disposed) return;
    this.reducedMotion = reduced;
    const flag = reduced ? 1.0 : 0.0;
    this.billboardMesh.material.uniforms.uReducedMotion.value = flag;
    this.auraMesh.material.uniforms.uReducedMotion.value = flag;
    this.particleSystem.setReducedMotion(reduced);
    this.update(0);
  }

  public setPixelRatio(dpr: number): void {
    this.particleSystem.setPixelRatio(dpr);
  }

  public update(dtMs: number): void {
    if (this.disposed) return;
    const safeDtSec = Math.min(0.1, Math.max(0, dtMs / 1000));
    this.elapsedSec += safeDtSec;

    const shaderTime = this.reducedMotion ? 0 : this.elapsedSec;
    this.billboardMesh.material.uniforms.uTime.value = shaderTime;
    this.auraMesh.material.uniforms.uTime.value = shaderTime;

    const scaleRollArr = this.aScaleRollAttr.array as Float32Array;
    let glowIdx = 0;
    let beamIdx = 0;

    for (let i = 0; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      const mode: CreatureMotionMode3D = this.carriedAll ? "carry" : entry.motionMode;
      const motion = computeCreatureMotionFrame(
        mode,
        this.elapsedSec,
        entry.phaseOffsetSec,
        this.reducedMotion,
      );
      const hopY = motion.offsetY * entry.scale;

      // Billboard anchor (bottom-center pivot)
      this.dummy.position.set(entry.x, entry.y + hopY, entry.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.billboardMesh.setMatrixAt(i, this.dummy.matrix);

      scaleRollArr[i * 3] = entry.scale * motion.scaleX;
      scaleRollArr[i * 3 + 1] = entry.scale * motion.scaleY;
      scaleRollArr[i * 3 + 2] = motion.rollRad;

      // Contact shadow shrinks subtly on jump apex
      const shadowScale = entry.scale * (0.68 - motion.offsetY * 0.42);
      this.dummy.position.set(entry.x, entry.y + 0.012, entry.z);
      this.dummy.scale.set(shadowScale, 1, shadowScale);
      this.dummy.updateMatrix();
      this.shadowMesh.setMatrixAt(i, this.dummy.matrix);

      const rarityParams = getRarityUniformParams(entry.rarity);
      if (rarityParams.hasGlow) {
        // Additive aura centered behind creature body
        this.dummy.position.set(entry.x, entry.y + hopY + entry.scale * 0.5, entry.z);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        this.auraMesh.setMatrixAt(glowIdx, this.dummy.matrix);

        // Floor ring
        const ringPulse = this.reducedMotion
          ? 1
          : 1 +
            Math.sin(this.elapsedSec * 3.1 + entry.phaseOffsetSec) *
              (entry.rarity === 3 ? 0.07 : 0.035);
        const ringScale = entry.scale * 0.72 * ringPulse;
        this.dummy.position.set(entry.x, entry.y + 0.022, entry.z);
        this.dummy.scale.set(ringScale, 1, ringScale);
        this.dummy.updateMatrix();
        this.ringMesh.setMatrixAt(glowIdx, this.dummy.matrix);
        glowIdx += 1;
      }

      if (rarityParams.hasBeam) {
        const beamPulse = this.reducedMotion
          ? 1
          : 0.92 + Math.sin(this.elapsedSec * 3.8 + entry.phaseOffsetSec) * 0.09;
        this.dummy.position.set(entry.x, entry.y + 0.02, entry.z);
        this.dummy.rotation.set(
          0,
          this.reducedMotion ? 0 : this.elapsedSec * 0.75 + entry.phaseOffsetSec,
          0,
        );
        this.dummy.scale.set(beamPulse, 1, beamPulse);
        this.dummy.updateMatrix();
        this.beamMesh.setMatrixAt(beamIdx, this.dummy.matrix);
        beamIdx += 1;
      }
    }

    this.billboardMesh.instanceMatrix.needsUpdate = true;
    this.aScaleRollAttr.needsUpdate = true;
    this.shadowMesh.instanceMatrix.needsUpdate = true;
    if (this.auraMesh.visible) {
      this.auraMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.ringMesh.visible) {
      this.ringMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.beamMesh.visible) {
      this.beamMesh.instanceMatrix.needsUpdate = true;
    }

    this.particleSystem.update(this.elapsedSec);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.particleSystem.dispose();
    this.root.removeFromParent();

    this.billboardMesh.geometry.dispose();
    this.billboardMesh.material.dispose();
    this.shadowMesh.geometry.dispose();
    this.shadowMesh.material.dispose();
    this.shadowTexture.dispose();
    this.auraMesh.geometry.dispose();
    this.auraMesh.material.dispose();
    this.ringMesh.geometry.dispose();
    this.ringMesh.material.dispose();
    this.beamMesh.geometry.dispose();
    this.beamMesh.material.dispose();
    this.beamTexture?.dispose();
  }
}
