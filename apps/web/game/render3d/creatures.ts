import * as THREE from "three";
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";
import {
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_RIDE_DURATION_MS,
  CONVEYOR_SPAWN_INTERVAL_MS,
  calcCreaturePrice,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import type { ArenaContract, CreatureRenderState } from "../render/types";
import {
  CreatureBillboardBatch3D,
  createCreatureSharedAssets3D,
  createCreatureVisual3D,
  loadCreatureAtlas3D,
  type CreateCreatureVisual3DOptions,
  type CreatureAtlas3D,
  type CreatureBatchEntry,
  type CreatureBillboardBatch3DOptions,
  type CreatureSharedAssets3D,
  type CreatureVisual3DHandle,
} from "./creatureVisual3d";
import {
  computeBeltCreatureMotion,
  computeBeltScheduleAtTime,
  worldPxToScene,
} from "./math";
import {
  detectReducedMotion,
  resolveDemoBeltMutation,
  resolveDemoPedestalMutation,
} from "./shaders/creatureShaderConfig";
import { RarityParticleSystem3D } from "./shaders/rarityParticles3d";
import { createShippingTagElement } from "./tags";

export {
  CreatureBillboardBatch3D,
  createCreatureSharedAssets3D,
  createCreatureVisual3D,
  loadCreatureAtlas3D,
  RarityParticleSystem3D,
  resolveDemoBeltMutation,
  resolveDemoPedestalMutation,
  type CreateCreatureVisual3DOptions,
  type CreatureAtlas3D,
  type CreatureBatchEntry,
  type CreatureBillboardBatch3DOptions,
  type CreatureSharedAssets3D,
  type CreatureVisual3DHandle,
};

interface PedestalPlacement {
  readonly id: string;
  readonly baseIndex: number;
  readonly pedestalIndex: number;
  readonly speciesId: SpeciesId;
  readonly rarityId: RarityId;
  readonly mutationId: MutationId;
  readonly showTag: boolean;
}

interface LiveVisual {
  readonly visual: CreatureVisual3DHandle;
  readonly tagObject: CSS2DObject | null;
}

interface ActiveBeltVisual {
  readonly id: string;
  readonly visual: CreatureVisual3DHandle;
  readonly tagObject: CSS2DObject;
}

const PEDESTAL_PLACEMENTS: readonly PedestalPlacement[] = [
  // Base 0 (local Crimson base)
  {
    id: "ped-0-0",
    baseIndex: 0,
    pedestalIndex: 0,
    speciesId: 1,
    rarityId: 0,
    mutationId: resolveDemoPedestalMutation(0, 0),
    showTag: true,
  },
  {
    id: "ped-0-1",
    baseIndex: 0,
    pedestalIndex: 1,
    speciesId: 6,
    rarityId: 1,
    mutationId: resolveDemoPedestalMutation(0, 1),
    showTag: true,
  },
  {
    id: "ped-0-4",
    baseIndex: 0,
    pedestalIndex: 4,
    speciesId: 9,
    rarityId: 2,
    mutationId: resolveDemoPedestalMutation(0, 4),
    showTag: false,
  },
  // Base 1 (locked Cobalt rival base — visible right above the belt!)
  {
    id: "ped-1-0",
    baseIndex: 1,
    pedestalIndex: 0,
    speciesId: 10,
    rarityId: 2,
    mutationId: resolveDemoPedestalMutation(1, 0),
    showTag: true,
  },
  {
    id: "ped-1-1",
    baseIndex: 1,
    pedestalIndex: 1,
    speciesId: 4,
    rarityId: 1,
    mutationId: resolveDemoPedestalMutation(1, 1),
    showTag: false,
  },
  {
    id: "ped-1-3",
    baseIndex: 1,
    pedestalIndex: 3,
    speciesId: 7,
    rarityId: 0,
    mutationId: resolveDemoPedestalMutation(1, 3),
    showTag: false,
  },
  // Base 2 (Emerald)
  {
    id: "ped-2-0",
    baseIndex: 2,
    pedestalIndex: 0,
    speciesId: 8,
    rarityId: 1,
    mutationId: resolveDemoPedestalMutation(2, 0),
    showTag: false,
  },
  {
    id: "ped-2-2",
    baseIndex: 2,
    pedestalIndex: 2,
    speciesId: 3,
    rarityId: 0,
    mutationId: resolveDemoPedestalMutation(2, 2),
    showTag: false,
  },
  // Bottom bases (3, 4, 5)
  {
    id: "ped-3-0",
    baseIndex: 3,
    pedestalIndex: 0,
    speciesId: 5,
    rarityId: 1,
    mutationId: resolveDemoPedestalMutation(3, 0),
    showTag: false,
  },
  {
    id: "ped-4-1",
    baseIndex: 4,
    pedestalIndex: 1,
    speciesId: 2,
    rarityId: 0,
    mutationId: resolveDemoPedestalMutation(4, 1),
    showTag: false,
  },
  {
    id: "ped-5-0",
    baseIndex: 5,
    pedestalIndex: 0,
    speciesId: 0,
    rarityId: 2,
    mutationId: resolveDemoPedestalMutation(5, 0),
    showTag: false,
  },
];

const BELT_TOP_Y = 0.29;
const PEDESTAL_TOP_Y = 0.24;
const CREATURE_SCALE = 1.25;
/** Above the raised arms of the player who carries it. */
const CARRIED_Y = 1.02;

export interface Creature3DManagerOptions {
  readonly showcase?: boolean;
}

/**
 * Loads the `/creatures/creatures.png` + `creatures.json` atlas once, and when
 * `showcase` is enabled populates pedestal billboard sprites with rarity &
 * mutation shaders plus the demo conveyor belt creature spawner.
 */
export class Creature3DManager {
  private readonly arena: ArenaContract;
  private readonly showcase: boolean;
  private readonly root = new THREE.Group();
  private readonly pedestalVisuals: CreatureVisual3DHandle[] = [];
  private readonly beltVisuals = new Map<string, ActiveBeltVisual>();
  private readonly liveVisuals = new Map<string, LiveVisual>();
  private liveCreatures: readonly CreatureRenderState[] = [];
  private readonly tagObjects: CSS2DObject[] = [];
  private readonly particleSystem: RarityParticleSystem3D;

  private atlas: CreatureAtlas3D | null = null;
  private sharedAssets: CreatureSharedAssets3D | null = null;
  private reducedMotion = detectReducedMotion();
  private reducedMotionQuery: MediaQueryList | null = null;
  private readonly handleMotionPrefChangeBound: (e: MediaQueryListEvent) => void;

  private lastElapsedMs: number | null = null;
  private ready = false;
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    arena: ArenaContract,
    options: Creature3DManagerOptions = {},
  ) {
    this.arena = arena;
    this.showcase = options.showcase ?? true;
    this.root.name = "creatures-root";
    scene.add(this.root);

    const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2) : 1;
    this.particleSystem = new RarityParticleSystem3D(192, dpr);
    this.particleSystem.setReducedMotion(this.reducedMotion);
    this.root.add(this.particleSystem.points);

    this.handleMotionPrefChangeBound = (event: MediaQueryListEvent) => {
      this.setReducedMotion(event.matches);
    };
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      this.reducedMotionQuery.addEventListener("change", this.handleMotionPrefChangeBound);
    }

    void this.loadAtlas();
  }

  private setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.particleSystem.setReducedMotion(reduced);
    for (const visual of this.pedestalVisuals) {
      visual.setReducedMotion(reduced);
    }
    for (const active of this.beltVisuals.values()) {
      active.visual.setReducedMotion(reduced);
    }
    for (const live of this.liveVisuals.values()) {
      live.visual.setReducedMotion(reduced);
    }
  }

  /** Replaces the creatures of a live round. Call it every frame; it does nothing in showcases. */
  public setLiveCreatures(creatures: readonly CreatureRenderState[]): void {
    this.liveCreatures = creatures;
  }

  private createLiveVisual(creature: CreatureRenderState): LiveVisual {
    const { id, placement, speciesId, rarityId } = creature;
    const scale =
      CREATURE_SCALE * (placement === "belt" ? (rarityId === 3 ? 1.12 : 1) : 0.94);
    const visual = createCreatureVisual3D({
      speciesId,
      rarity: rarityId,
      mutation: creature.mutationId,
      scale,
      motionMode: placement === "belt" ? "belt" : "idle",
      reducedMotion: this.reducedMotion,
      sharedAssets: this.sharedAssets ?? undefined,
      particleSystem: this.particleSystem,
      emitterId: id,
    });
    let tagObject: CSS2DObject | null = null;
    if (placement !== "carried") {
      tagObject = new CSS2DObject(
        createShippingTagElement({
          id,
          speciesId,
          rarityId,
          price: creature.price,
          compact: placement === "pedestal",
        }),
      );
      tagObject.position.set(0, scale * 1.08, 0);
      visual.object3d.add(tagObject);
    }
    this.root.add(visual.object3d);
    return { visual, tagObject };
  }

  private destroyLiveVisual({ visual, tagObject }: LiveVisual): void {
    if (tagObject) {
      tagObject.element.remove();
      visual.object3d.remove(tagObject);
    }
    visual.dispose();
  }

  private updateLive(elapsedMs: number, dtMs: number): void {
    const present = new Set<string>();
    const { startPx, lengthPx } = this.arena.belt;
    for (const creature of this.liveCreatures) {
      present.add(creature.id);
      let live = this.liveVisuals.get(creature.id);
      if (!live) {
        live = this.createLiveVisual(creature);
        this.liveVisuals.set(creature.id, live);
      }
      const { object3d } = live.visual;
      if (creature.placement === "belt") {
        // Creatures ride from the center to either end, so both ends count as the exit.
        const fromCenter = Math.abs(creature.x - startPx.x - lengthPx / 2) / (lengthPx / 2);
        const motion = computeBeltCreatureMotion(
          creature.ageMs ?? Number.POSITIVE_INFINITY,
          fromCenter,
          this.reducedMotion,
        );
        const at = worldPxToScene(creature, BELT_TOP_Y + motion.offsetY, this.arena.tileSize);
        object3d.position.set(at.x, at.y, at.z);
        object3d.scale.set(motion.scaleX, motion.scaleY, motion.scaleX);
        if (live.tagObject) {
          live.tagObject.element.style.opacity =
            motion.tagOpacity >= 0.999 ? "" : motion.tagOpacity.toFixed(3);
        }
      } else {
        const height = creature.placement === "carried" ? CARRIED_Y : PEDESTAL_TOP_Y;
        const at = worldPxToScene(creature, height, this.arena.tileSize);
        object3d.position.set(at.x, at.y, at.z);
      }
      object3d.updateMatrixWorld(true);
      live.visual.update(dtMs);
    }
    for (const [id, live] of this.liveVisuals) {
      if (present.has(id)) continue;
      this.destroyLiveVisual(live);
      this.liveVisuals.delete(id);
    }
    this.particleSystem.update(elapsedMs / 1000);
  }

  private async loadAtlas(): Promise<void> {
    try {
      const loadedAtlas = await loadCreatureAtlas3D("/creatures");
      if (this.disposed) {
        loadedAtlas.dispose();
        return;
      }

      this.atlas = loadedAtlas;
      this.sharedAssets = createCreatureSharedAssets3D(loadedAtlas);
      if (this.showcase) {
        this.spawnPedestalCreatures();
      }
      this.ready = true;
      this.update(this.lastElapsedMs ?? 0);
    } catch {
      // Keep scene running cleanly if atlas load is interrupted during unmount
    }
  }

  private spawnPedestalCreatures(): void {
    if (!this.sharedAssets) return;

    for (const placement of PEDESTAL_PLACEMENTS) {
      const base = this.arena.bases[placement.baseIndex];
      const pedestal = base?.pedestals[placement.pedestalIndex];
      if (!base || !pedestal) continue;

      const pos = worldPxToScene(pedestal.px, PEDESTAL_TOP_Y, this.arena.tileSize);
      const scale = CREATURE_SCALE * 0.94;
      const visual = createCreatureVisual3D({
        speciesId: placement.speciesId,
        rarity: placement.rarityId,
        mutation: placement.mutationId,
        scale,
        motionMode: "idle",
        phaseOffsetSec: placement.baseIndex * 1.1 + placement.pedestalIndex * 0.7,
        reducedMotion: this.reducedMotion,
        sharedAssets: this.sharedAssets,
        particleSystem: this.particleSystem,
        emitterId: placement.id,
      });

      visual.object3d.position.set(pos.x, pos.y, pos.z);
      this.root.add(visual.object3d);
      visual.object3d.updateMatrixWorld(true);
      visual.update(0);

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
        tagObj.position.set(0, scale * 1.05, 0);
        visual.object3d.add(tagObj);
        this.tagObjects.push(tagObj);
      }

      this.pedestalVisuals.push(visual);
    }
  }

  private createBeltItemVisual(
    id: string,
    speciesId: SpeciesId,
    rarityId: RarityId,
    price: number,
    spawnIndex: number,
  ): ActiveBeltVisual {
    const mutationId = resolveDemoBeltMutation(spawnIndex);
    const scale = rarityId === 3 ? CREATURE_SCALE * 1.12 : CREATURE_SCALE;

    const visual = createCreatureVisual3D({
      speciesId,
      rarity: rarityId,
      mutation: mutationId,
      scale,
      motionMode: "belt",
      phaseOffsetSec: spawnIndex * 1.37,
      reducedMotion: this.reducedMotion,
      sharedAssets: this.sharedAssets ?? undefined,
      particleSystem: this.particleSystem,
      emitterId: id,
    });

    const tagEl = createShippingTagElement({
      id,
      speciesId,
      rarityId,
      price,
      compact: false,
    });
    const tagObject = new CSS2DObject(tagEl);
    tagObject.position.set(0, scale * 1.08, 0);
    visual.object3d.add(tagObject);

    this.root.add(visual.object3d);
    return {
      id,
      visual,
      tagObject,
    };
  }

  private destroyBeltVisual(active: ActiveBeltVisual): void {
    active.tagObject.element.remove();
    active.visual.object3d.remove(active.tagObject);
    active.visual.dispose();
  }

  public update(elapsedMs: number): void {
    if (!this.ready || this.disposed) {
      this.lastElapsedMs = elapsedMs;
      return;
    }

    const dtMs =
      this.lastElapsedMs === null ? 0 : Math.min(100, Math.max(0, elapsedMs - this.lastElapsedMs));
    this.lastElapsedMs = elapsedMs;

    if (!this.showcase) {
      this.updateLive(elapsedMs, dtMs);
      return;
    }

    // Pedestal idle squash-and-stretch bob + shader time
    for (const visual of this.pedestalVisuals) {
      visual.update(dtMs);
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
      let active = this.beltVisuals.get(item.id);
      if (!active) {
        active = this.createBeltItemVisual(
          item.id,
          item.speciesId,
          item.rarityId,
          item.price,
          item.spawnIndex,
        );
        this.beltVisuals.set(item.id, active);
      }

      const ageMs = elapsedMs - item.spawnTimeMs;
      const motion = computeBeltCreatureMotion(ageMs, item.position.progress, this.reducedMotion);
      const scenePos = worldPxToScene(
        { x: item.position.x, y: item.position.y },
        BELT_TOP_Y + motion.offsetY,
        this.arena.tileSize,
      );
      active.visual.object3d.position.set(scenePos.x, scenePos.y, scenePos.z);
      active.visual.object3d.scale.set(motion.scaleX, motion.scaleY, motion.scaleX);
      active.tagObject.element.style.opacity =
        motion.tagOpacity >= 0.999 ? "" : motion.tagOpacity.toFixed(3);
      active.visual.object3d.updateMatrixWorld(true);
      active.visual.update(dtMs);
    }

    // Remove belt creatures that completed their ride
    for (const [id, active] of this.beltVisuals.entries()) {
      if (!activeIds.has(id)) {
        this.destroyBeltVisual(active);
        this.beltVisuals.delete(id);
      }
    }

    // Update the single shared particle system once per frame
    this.particleSystem.update(elapsedMs / 1000);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.reducedMotionQuery?.removeEventListener("change", this.handleMotionPrefChangeBound);
    this.reducedMotionQuery = null;

    for (const active of this.beltVisuals.values()) {
      this.destroyBeltVisual(active);
    }
    this.beltVisuals.clear();

    for (const live of this.liveVisuals.values()) {
      this.destroyLiveVisual(live);
    }
    this.liveVisuals.clear();

    for (const visual of this.pedestalVisuals) {
      visual.dispose();
    }
    this.pedestalVisuals.length = 0;

    for (const tag of this.tagObjects) {
      tag.element.remove();
    }
    this.tagObjects.length = 0;

    this.particleSystem.dispose();
    this.sharedAssets?.dispose();
    this.sharedAssets = null;
    this.atlas?.dispose();
    this.atlas = null;

    this.root.removeFromParent();
  }
}
