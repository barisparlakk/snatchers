export {
  CREATURE_ATLAS_BASE_PATH,
  CREATURE_ATLAS_KEY,
  CREATURE_SPRITE_SIZE_PX,
  FX_TEXTURE_KEYS,
  MUTATION_VISUALS,
  PIPELINE_KEYS,
  RARITY_VISUALS,
  getCanvasMutationTint,
  getSpeciesFrameKey,
  hsvToHex,
  type CreatureMotionMode,
  type MutationVisualSpec,
  type RarityVisualSpec,
} from "./constants";

export {
  DIAMOND_MUTATION_FRAG,
  DiamondMutationPipeline,
  GOLD_MUTATION_FRAG,
  GoldMutationPipeline,
  RAINBOW_MUTATION_FRAG,
  RainbowMutationPipeline,
  applyMutationVisual,
  isWebGLRenderer,
  registerCreaturePipelines,
  type MutationVisualHandle,
} from "./mutationPipelines";

export {
  attachRarityEffect,
  ensureRarityFxTextures,
  triggerLegendaryAnnouncement,
  type RarityEffectHandle,
  type RarityEffectOptions,
} from "./rarityEffects";

export {
  attachCreatureMotion,
  type CreatureMotionController,
  type CreatureTweenOptions,
} from "./creatureTweens";

export {
  createCreatureVisual,
  preloadCreatureAtlas,
  type CreatureVisualHandle,
  type CreatureVisualOptions,
} from "./creatureVisual";
