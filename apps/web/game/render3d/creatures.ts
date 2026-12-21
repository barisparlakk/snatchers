import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import {
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_RIDE_DURATION_MS,
  CONVEYOR_SPAWN_INTERVAL_MS,
  SPECIES_BY_ID,
  calcCreaturePrice,
  type RarityId,
  type SpeciesId,
} from "shared";
import { RARITY_VISUALS } from "../render/shaders/constants";
import type { ArenaContract } from "../render/types";
import { computeBeltScheduleAtTime, worldPxToScene } from "./math";
import { createShippingTagElement } from "./tags";
import { createBeamTexture, createGroundShadowTexture } from "./textures";

interface AtlasFrameRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface CreatureAtlasJson {
  readonly frames: Readonly<Record<string, { readonly frame: AtlasFrameRect }>>;
  readonly meta: {
    readonly size: { readonly w: number; readonly h: number };
  };
}

interface PedestalPlacement {
  readonly id: string;
  readonly baseIndex: number;
  readonly pedestalIndex: number;
  readonly speciesId: SpeciesId;
  readonly rarityId: RarityId;
  readonly showTag: boolean;
}

interface ActiveBeltVisual {
  readonly id: string;
  readonly group: THREE.Group;
  readonly sprite: THREE.Sprite;
  readonly spriteMaterial: THREE.SpriteMaterial;
  readonly tagObject: CSS2DObject;
  readonly beamMesh: THREE.Mesh | null;
  readonly ringMesh: THREE.Mesh | null;
  readonly bobPhase: number;
  readonly isLegendary: boolean;
}

interface PedestalVisual {
  readonly sprite: THREE.Sprite;
  readonly baseY: number;
  readonly bobPhase: number;
  readonly beamMesh: THREE.Mesh | null;
}

const PEDESTAL_PLACEMENTS: readonly PedestalPlacement[] = [
  // Base 0 (local Crimson base)
  { id: "ped-0-0", baseIndex: 0, pedestalIndex: 0, speciesId: 1, rarityId: 0, showTag: true },
  { id: "ped-0-1", baseIndex: 0, pedestalIndex: 1, speciesId: 6, rarityId: 1, showTag: true },
  { id: "ped-0-4", baseIndex: 0, pedestalIndex: 4, speciesId: 9, rarityId: 2, showTag: false },
  // Base 1 (locked Cobalt rival base — visible right above the belt!)
  { id: "ped-1-0", baseIndex: 1, pedestalIndex: 0, speciesId: 10, rarityId: 2, showTag: true },
  { id: "ped-1-1", baseIndex: 1, pedestalIndex: 1, speciesId: 4, rarityId: 1, showTag: false },
  { id: "ped-1-3", baseIndex: 1, pedestalIndex: 3, speciesId: 7, rarityId: 0, showTag: false },
  // Base 2 (Emerald)
  { id: "ped-2-0", baseIndex: 2, pedestalIndex: 0, speciesId: 8, rarityId: 1, showTag: false },
  { id: "ped-2-2", baseIndex: 2, pedestalIndex: 2, speciesId: 3, rarityId: 0, showTag: false },
  // Bottom bases (3, 4, 5)
  { id: "ped-3-0", baseIndex: 3, pedestalIndex: 0, speciesId: 5, rarityId: 1, showTag: false },
  { id: "ped-4-1", baseIndex: 4, pedestalIndex: 1, speciesId: 2, rarityId: 0, showTag: false },
  { id: "ped-5-0", baseIndex: 5, pedestalIndex: 0, speciesId: 0, rarityId: 2, showTag: false },
];

const LEGENDARY_TINT = 0xffe07a;
const BELT_TOP_Y = 0.29;
const PEDESTAL_TOP_Y = 0.24;
const CREATURE_SCALE = 1.25;

/**
 * Loads the existing `/creatures/creatures.png` + `creatures.json` atlas once,
 * populates pedestal billboard sprites, and runs the live conveyor belt creature spawner
 * with shipping tags and legendary vertical light beams.
 */
export class Creature3DManager {
  private readonly arena: ArenaContract;
  private readonly root = new THREE.Group();
  private readonly speciesTextures = new Map<SpeciesId, THREE.Texture>();
  private readonly ownedMaterials: THREE.Material[] = [];
  private readonly ownedGeometries: THREE.BufferGeometry[] = [];
  private readonly ownedTextures: THREE.Texture[] = [];
  private readonly pedestalVisuals: PedestalVisual[] = [];
  private readonly beltVisuals = new Map<string, ActiveBeltVisual>();
  private readonly tagObjects: CSS2DObject[] = [];

  private readonly shadowGeometry: THREE.PlaneGeometry;
  private readonly shadowMaterial: THREE.MeshBasicMaterial;
  private readonly beamGeometry: THREE.CylinderGeometry;
  private readonly beamMaterial: THREE.MeshBasicMaterial;
  private readonly legendaryRingGeometry: THREE.RingGeometry;
  private readonly legendaryRingMaterial: THREE.MeshBasicMaterial;

  private baseAtlasTexture: THREE.Texture | null = null;
  private ready = false;
  private disposed = false;

  constructor(scene: THREE.Scene, arena: ArenaContract) {
    this.arena = arena;
    this.root.name = "creatures-root";
    scene.add(this.root);

    const shadowTex = createGroundShadowTexture();
    const beamTex = createBeamTexture();
    this.ownedTextures.push(shadowTex, beamTex);

    this.shadowGeometry = new THREE.PlaneGeometry(0.95, 0.95);
    this.shadowGeometry.rotateX(-Math.PI / 2);
    this.shadowMaterial = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
    });

    this.beamGeometry = new THREE.CylinderGeometry(0.36, 0.58, 5.6, 16, 1, true);
    this.beamMaterial = new THREE.MeshBasicMaterial({
      map: beamTex,
      color: 0xffd24c,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.legendaryRingGeometry = new THREE.RingGeometry(0.38, 0.56, 24);
    this.legendaryRingGeometry.rotateX(-Math.PI / 2);
    this.legendaryRingMaterial = new THREE.MeshBasicMaterial({
      color: 0xffd24c,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.ownedGeometries.push(
      this.shadowGeometry,
      this.beamGeometry,
      this.legendaryRingGeometry,
    );
    this.ownedMaterials.push(
      this.shadowMaterial,
      this.beamMaterial,
      this.legendaryRingMaterial,
    );

    void this.loadAtlas();
  }

  private async loadAtlas(): Promise<void> {
    try {
      const response = await fetch("/creatures/creatures.json");
      if (!response.ok || this.disposed) return;
      const atlasJson = (await response.json()) as CreatureAtlasJson;
      if (this.disposed) return;

      const loader = new THREE.TextureLoader();
      const baseTex = await loader.loadAsync("/creatures/creatures.png");
      if (this.disposed) {
        baseTex.dispose();
        return;
      }

      baseTex.colorSpace = THREE.SRGBColorSpace;
      baseTex.generateMipmaps = false;
      baseTex.minFilter = THREE.LinearFilter;
      baseTex.magFilter = THREE.LinearFilter;
      this.baseAtlasTexture = baseTex;
      this.ownedTextures.push(baseTex);

      const atlasW = atlasJson.meta.size.w;
      const atlasH = atlasJson.meta.size.h;
      const padPx = 0.75;

      for (const species of Object.values(SPECIES_BY_ID)) {
        const entry = atlasJson.frames[species.key];
        if (!entry) continue;
        const { x, y, w, h } = entry.frame;
        const tex = baseTex.clone();
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.repeat.set((w - padPx * 2) / atlasW, (h - padPx * 2) / atlasH);
        tex.offset.set(
          (x + padPx) / atlasW,
          1 - (y + h - padPx) / atlasH,
        );
        tex.needsUpdate = true;
        this.speciesTextures.set(species.id, tex);
        this.ownedTextures.push(tex);
      }

      this.spawnPedestalCreatures();
      this.ready = true;
      this.update(0);
    } catch {
      // Keep scene running cleanly if atlas load is interrupted during unmount
    }
  }

  private createCreatureSpriteMaterial(
    speciesId: SpeciesId,
    rarityId: RarityId,
  ): THREE.SpriteMaterial {
    const tex = this.speciesTextures.get(speciesId) ?? this.baseAtlasTexture;
    const isLegendary = rarityId === 3;
    const mat = new THREE.SpriteMaterial({
      map: tex ?? undefined,
      color: isLegendary ? LEGENDARY_TINT : 0xffffff,
      transparent: true,
      alphaTest: 0.08,
      depthWrite: true,
    });
    return mat;
  }

  private spawnPedestalCreatures(): void {
    for (const placement of PEDESTAL_PLACEMENTS) {
      const base = this.arena.bases[placement.baseIndex];
      const pedestal = base?.pedestals[placement.pedestalIndex];
      if (!base || !pedestal) continue;

      const pos = worldPxToScene(pedestal.px, PEDESTAL_TOP_Y, this.arena.tileSize);
      const group = new THREE.Group();
      group.position.set(pos.x, pos.y, pos.z);

      // Contact shadow on pedestal top
      const shadow = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
      shadow.position.y = 0.01;
      shadow.scale.setScalar(0.75);
      group.add(shadow);

      // Rarity subtle base ring for Rare/Epic
      const raritySpec = RARITY_VISUALS[placement.rarityId];
      if (raritySpec.glowColor !== null && placement.rarityId >= 1) {
        const ringMat = new THREE.MeshBasicMaterial({
          color: raritySpec.glowColor,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        this.ownedMaterials.push(ringMat);
        const ring = new THREE.Mesh(this.legendaryRingGeometry, ringMat);
        ring.position.y = 0.02;
        ring.scale.setScalar(0.82);
        group.add(ring);
      }

      const spriteMat = this.createCreatureSpriteMaterial(
        placement.speciesId,
        placement.rarityId,
      );
      this.ownedMaterials.push(spriteMat);

      const sprite = new THREE.Sprite(spriteMat);
      const baseY = CREATURE_SCALE * 0.48;
      sprite.scale.set(CREATURE_SCALE * 0.92, CREATURE_SCALE * 0.92, 1);
      sprite.position.y = baseY;
      group.add(sprite);

      let beamMesh: THREE.Mesh | null = null;
      if (placement.rarityId === 3) {
        beamMesh = new THREE.Mesh(this.beamGeometry, this.beamMaterial);
        beamMesh.position.y = 2.6;
        group.add(beamMesh);
      }

      if (placement.showTag) {
        const price = calcCreaturePrice(placement.speciesId, placement.rarityId);
        const tagEl = createShippingTagElement({
          id: placement.id,
          speciesId: placement.speciesId,
          rarityId: placement.rarityId,
          price,
          compact: true,
        });
        const tagObj = new CSS2DObject(tagEl);
        tagObj.position.set(0, CREATURE_SCALE * 0.92, 0);
        group.add(tagObj);
        this.tagObjects.push(tagObj);
      }

      this.root.add(group);
      this.pedestalVisuals.push({
        sprite,
        baseY,
        bobPhase: placement.baseIndex * 1.1 + placement.pedestalIndex * 0.7,
        beamMesh,
      });
    }
  }

  private createBeltItemVisual(
    id: string,
    speciesId: SpeciesId,
    rarityId: RarityId,
    price: number,
    spawnIndex: number,
  ): ActiveBeltVisual {
    const isLegendary = rarityId === 3;
    const group = new THREE.Group();

    const shadow = new THREE.Mesh(this.shadowGeometry, this.shadowMaterial);
    shadow.position.y = 0.015;
    group.add(shadow);

    const spriteMaterial = this.createCreatureSpriteMaterial(speciesId, rarityId);
    const sprite = new THREE.Sprite(spriteMaterial);
    const scale = isLegendary ? CREATURE_SCALE * 1.12 : CREATURE_SCALE;
    sprite.scale.set(scale, scale, 1);
    sprite.position.y = scale * 0.48;
    group.add(sprite);

    let beamMesh: THREE.Mesh | null = null;
    let ringMesh: THREE.Mesh | null = null;

    if (isLegendary) {
      beamMesh = new THREE.Mesh(this.beamGeometry, this.beamMaterial);
      beamMesh.position.y = 2.65;
      group.add(beamMesh);

      ringMesh = new THREE.Mesh(this.legendaryRingGeometry, this.legendaryRingMaterial);
      ringMesh.position.y = 0.03;
      group.add(ringMesh);
    } else if (rarityId >= 1) {
      const raritySpec = RARITY_VISUALS[rarityId];
      if (raritySpec.glowColor !== null) {
        const ringMat = new THREE.MeshBasicMaterial({
          color: raritySpec.glowColor,
          transparent: true,
          opacity: 0.48,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        ringMesh = new THREE.Mesh(this.legendaryRingGeometry, ringMat);
        ringMesh.position.y = 0.025;
        ringMesh.scale.setScalar(0.85);
        group.add(ringMesh);
      }
    }

    const tagEl = createShippingTagElement({
      id,
      speciesId,
      rarityId,
      price,
      compact: false,
    });
    const tagObject = new CSS2DObject(tagEl);
    tagObject.position.set(0, scale * 0.95, 0);
    group.add(tagObject);

    this.root.add(group);
    return {
      id,
      group,
      sprite,
      spriteMaterial,
      tagObject,
      beamMesh,
      ringMesh,
      bobPhase: spawnIndex * 1.37,
      isLegendary,
    };
  }

  private destroyBeltVisual(visual: ActiveBeltVisual): void {
    visual.tagObject.element.remove();
    visual.group.remove(visual.tagObject);
    this.root.remove(visual.group);
    visual.spriteMaterial.dispose();
    if (
      visual.ringMesh &&
      visual.ringMesh.material !== this.legendaryRingMaterial &&
      visual.ringMesh.material instanceof THREE.Material
    ) {
      visual.ringMesh.material.dispose();
    }
  }

  public update(elapsedMs: number): void {
    if (!this.ready || this.disposed) return;

    const elapsedSec = elapsedMs / 1000;

    // Gentle idle bob on pedestal creatures
    for (const ped of this.pedestalVisuals) {
      ped.sprite.position.y = ped.baseY + Math.sin(elapsedSec * 2.6 + ped.bobPhase) * 0.045;
    }

    // Update conveyor belt creatures strictly from shared timing constants
    const scheduled = computeBeltScheduleAtTime(
      this.arena.belt,
      elapsedMs,
      CONVEYOR_SPAWN_INTERVAL_MS,
      CONVEYOR_RIDE_DURATION_MS,
      CONVEYOR_MAX_VISIBLE_ITEMS,
    );

    const activeIds = new Set<string>();
    for (const item of scheduled) {
      activeIds.add(item.id);
      let visual = this.beltVisuals.get(item.id);
      if (!visual) {
        visual = this.createBeltItemVisual(
          item.id,
          item.speciesId,
          item.rarityId,
          item.price,
          item.spawnIndex,
        );
        this.beltVisuals.set(item.id, visual);
      }

      const scenePos = worldPxToScene(
        { x: item.position.x, y: item.position.y },
        BELT_TOP_Y,
        this.arena.tileSize,
      );
      visual.group.position.set(scenePos.x, scenePos.y, scenePos.z);

      const baseY = (visual.isLegendary ? CREATURE_SCALE * 1.12 : CREATURE_SCALE) * 0.48;
      visual.sprite.position.y =
        baseY + Math.sin(elapsedSec * 3.2 + visual.bobPhase) * 0.055;

      if (visual.beamMesh) {
        const pulse = 0.92 + Math.sin(elapsedSec * 4.0) * 0.1;
        visual.beamMesh.scale.set(pulse, 1, pulse);
        visual.beamMesh.rotation.y = elapsedSec * 0.8;
      }
      if (visual.ringMesh && visual.isLegendary) {
        const ringScale = 1 + Math.sin(elapsedSec * 3.6) * 0.08;
        visual.ringMesh.scale.setScalar(ringScale);
      }
    }

    // Remove belt creatures that completed their ride
    for (const [id, visual] of this.beltVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.destroyBeltVisual(visual);
        this.beltVisuals.delete(id);
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const visual of this.beltVisuals.values()) {
      this.destroyBeltVisual(visual);
    }
    this.beltVisuals.clear();

    for (const tag of this.tagObjects) {
      tag.element.remove();
    }
    this.tagObjects.length = 0;

    this.root.removeFromParent();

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
    this.speciesTextures.clear();
    this.baseAtlasTexture = null;
  }
}
