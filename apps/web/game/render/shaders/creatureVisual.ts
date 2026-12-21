import * as Phaser from "phaser";
import type { MutationId, RarityId, SpeciesId, SpeciesKey } from "shared";
import {
  CREATURE_ATLAS_BASE_PATH,
  CREATURE_ATLAS_KEY,
  CREATURE_SPRITE_SIZE_PX,
  getSpeciesFrameKey,
  type CreatureMotionMode,
} from "./constants";
import { attachCreatureMotion, type CreatureMotionController } from "./creatureTweens";
import {
  applyMutationVisual,
  registerCreaturePipelines,
  type MutationVisualHandle,
} from "./mutationPipelines";
import { attachRarityEffect, type RarityEffectHandle } from "./rarityEffects";

/**
 * Queue loading the creature sprite sheet + JSON Hash atlas in a scene's `preload()`.
 */
export function preloadCreatureAtlas(
  scene: Phaser.Scene,
  basePath: string = CREATURE_ATLAS_BASE_PATH,
): void {
  if (scene.textures.exists(CREATURE_ATLAS_KEY)) {
    return;
  }
  const normalizedBase = basePath.replace(/\/+$/, "");
  scene.load.atlas(
    CREATURE_ATLAS_KEY,
    `${normalizedBase}/creatures.png`,
    `${normalizedBase}/creatures.json`,
  );
}

export interface CreatureVisualOptions {
  x: number;
  y: number;
  species: SpeciesId | SpeciesKey;
  rarityId: RarityId;
  mutationId: MutationId;
  /** Target visual size in px (default: 64). */
  displaySize?: number;
  /** Initial squash-and-stretch animation mode (default: "idle"). */
  motion?: CreatureMotionMode;
  /** Keep legendary beams compact (useful in dense grid views). */
  compactBeam?: boolean;
  /** Enable rarity particle emitters (default: true). */
  enableParticles?: boolean;
  /** Force Canvas tint fallback even on a WebGL renderer (useful for testing). */
  forceCanvasFallback?: boolean;
  /** Phase offset in ms to desynchronize animations across groups. */
  phaseOffsetMs?: number;
}

export interface CreatureVisualHandle {
  readonly container: Phaser.GameObjects.Container;
  readonly sprite: Phaser.GameObjects.Sprite;
  readonly mutationMode: "webgl" | "canvas";
  setMotion(mode: CreatureMotionMode): void;
  setRarity(rarityId: RarityId): void;
  setMutation(mutationId: MutationId, forceCanvasFallback?: boolean): void;
  setSpecies(species: SpeciesId | SpeciesKey): void;
  destroy(): void;
}

/**
 * Create a fully styled Snatchers creature visual combining:
 * - Species sprite from the packed 128x128 atlas
 * - Rarity glow / particles / legendary gold beam
 * - Mutation shader (WebGL) or graceful tint fallback (Canvas)
 * - Idle / carried squash-and-stretch motion tweens
 */
export function createCreatureVisual(
  scene: Phaser.Scene,
  options: CreatureVisualOptions,
): CreatureVisualHandle {
  registerCreaturePipelines(scene.game);

  const displaySize = options.displaySize ?? 64;
  const baseScale = displaySize / CREATURE_SPRITE_SIZE_PX;
  const phaseOffsetMs = options.phaseOffsetMs ?? 0;

  const container = scene.add.container(options.x, options.y);
  const frameKey = getSpeciesFrameKey(options.species);

  const sprite = scene.add.sprite(0, 0, CREATURE_ATLAS_KEY, frameKey).setScale(baseScale);
  container.add(sprite);

  let rarityHandle: RarityEffectHandle = attachRarityEffect(scene, container, options.rarityId, {
    displaySize,
    compactBeam: options.compactBeam,
    enableParticles: options.enableParticles,
    phaseOffsetMs,
  });

  let mutationHandle: MutationVisualHandle = applyMutationVisual(scene, sprite, options.mutationId, {
    forceCanvasFallback: options.forceCanvasFallback,
    phaseOffsetSec: phaseOffsetMs * 0.001,
  });

  const motionController: CreatureMotionController = attachCreatureMotion(
    scene,
    sprite,
    options.motion ?? "idle",
    {
      baseY: 0,
      baseScale,
      phaseOffsetMs,
    },
  );

  let destroyed = false;

  return {
    container,
    sprite,
    get mutationMode() {
      return mutationHandle.mode;
    },
    setMotion(mode: CreatureMotionMode) {
      if (destroyed) return;
      motionController.setMode(mode);
    },
    setRarity(rarityId: RarityId) {
      if (destroyed) return;
      rarityHandle.destroy();
      rarityHandle = attachRarityEffect(scene, container, rarityId, {
        displaySize,
        compactBeam: options.compactBeam,
        enableParticles: options.enableParticles,
        phaseOffsetMs,
      });
    },
    setMutation(mutationId: MutationId, forceCanvasFallback?: boolean) {
      if (destroyed) return;
      mutationHandle.destroy();
      mutationHandle = applyMutationVisual(scene, sprite, mutationId, {
        forceCanvasFallback: forceCanvasFallback ?? options.forceCanvasFallback,
        phaseOffsetSec: phaseOffsetMs * 0.001,
      });
    },
    setSpecies(species: SpeciesId | SpeciesKey) {
      if (destroyed) return;
      sprite.setFrame(getSpeciesFrameKey(species));
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      motionController.destroy();
      mutationHandle.destroy();
      rarityHandle.destroy();
      if (container.scene) {
        container.destroy(true);
      }
    },
  };
}
