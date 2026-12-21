import {
  MUTATION_BY_ID,
  RARITY_BY_ID,
  SPECIES_BY_ID,
  type MutationId,
  type MutationKey,
  type RarityId,
  type RarityKey,
  type SpeciesId,
  type SpeciesKey,
} from "shared";

export const CREATURE_ATLAS_KEY = "snatchers-creatures" as const;
export const CREATURE_ATLAS_BASE_PATH = "/creatures" as const;
export const CREATURE_SPRITE_SIZE_PX = 128 as const;

export const PIPELINE_KEYS = {
  gold: "snatchers-mutation-gold",
  diamond: "snatchers-mutation-diamond",
  rainbow: "snatchers-mutation-rainbow",
} as const;

export const FX_TEXTURE_KEYS = {
  glow: "snatchers-fx-glow",
  spark: "snatchers-fx-spark",
  beam: "snatchers-fx-beam",
  ring: "snatchers-fx-ring",
} as const;

export type CreatureMotionMode = "idle" | "carry" | "static";

export interface RarityVisualSpec {
  readonly id: RarityId;
  readonly key: RarityKey;
  readonly name: string;
  readonly glowColor: number | null;
  readonly glowAlpha: number;
  readonly particleColors: readonly number[];
  readonly hasParticles: boolean;
  readonly hasBeam: boolean;
  readonly badgeHex: string;
}

export const RARITY_VISUALS: Readonly<Record<RarityId, RarityVisualSpec>> = {
  0: {
    id: 0,
    key: "common",
    name: RARITY_BY_ID[0].name,
    glowColor: null,
    glowAlpha: 0,
    particleColors: [],
    hasParticles: false,
    hasBeam: false,
    badgeHex: "#94a3b8",
  },
  1: {
    id: 1,
    key: "rare",
    name: RARITY_BY_ID[1].name,
    glowColor: 0x38bdf8,
    glowAlpha: 0.72,
    particleColors: [],
    hasParticles: false,
    hasBeam: false,
    badgeHex: "#38bdf8",
  },
  2: {
    id: 2,
    key: "epic",
    name: RARITY_BY_ID[2].name,
    glowColor: 0xa855f7,
    glowAlpha: 0.82,
    particleColors: [0xc084fc, 0xe879f9, 0xf5d0fe],
    hasParticles: true,
    hasBeam: false,
    badgeHex: "#c084fc",
  },
  3: {
    id: 3,
    key: "legendary",
    name: RARITY_BY_ID[3].name,
    glowColor: 0xfacc15,
    glowAlpha: 0.92,
    particleColors: [0xfef08a, 0xfacc15, 0xf59e0b, 0xffffff],
    hasParticles: true,
    hasBeam: true,
    badgeHex: "#facc15",
  },
};

export interface MutationVisualSpec {
  readonly id: MutationId;
  readonly key: MutationKey;
  readonly name: string;
  readonly pipelineKey: string | null;
  readonly canvasTint: number | null;
  readonly animatedCanvasTint: boolean;
  readonly badgeHex: string;
}

export const MUTATION_VISUALS: Readonly<Record<MutationId, MutationVisualSpec>> = {
  0: {
    id: 0,
    key: "none",
    name: MUTATION_BY_ID[0].name,
    pipelineKey: null,
    canvasTint: null,
    animatedCanvasTint: false,
    badgeHex: "#94a3b8",
  },
  1: {
    id: 1,
    key: "gold",
    name: MUTATION_BY_ID[1].name,
    pipelineKey: PIPELINE_KEYS.gold,
    canvasTint: 0xffd24c,
    animatedCanvasTint: false,
    badgeHex: "#f5b82e",
  },
  2: {
    id: 2,
    key: "diamond",
    name: MUTATION_BY_ID[2].name,
    pipelineKey: PIPELINE_KEYS.diamond,
    canvasTint: 0x9beeff,
    animatedCanvasTint: false,
    badgeHex: "#67e8f9",
  },
  3: {
    id: 3,
    key: "rainbow",
    name: MUTATION_BY_ID[3].name,
    pipelineKey: PIPELINE_KEYS.rainbow,
    canvasTint: 0xff80c8,
    animatedCanvasTint: true,
    badgeHex: "#f472b6",
  },
};

/**
 * Resolve either a numeric SpeciesId (0..11) or SpeciesKey into its atlas frame name.
 */
export function getSpeciesFrameKey(species: SpeciesId | SpeciesKey): SpeciesKey {
  if (typeof species === "number") {
    return SPECIES_BY_ID[species].key;
  }
  return species;
}

/**
 * Convert HSV ([0, 1] hue, saturation, value) to a 24-bit RGB integer tint for Canvas fallback.
 */
export function hsvToHex(h: number, s: number, v: number): number {
  const hue = ((h % 1) + 1) % 1;
  const sat = Math.max(0, Math.min(1, s));
  const val = Math.max(0, Math.min(1, v));

  const i = Math.floor(hue * 6);
  const f = hue * 6 - i;
  const p = val * (1 - sat);
  const q = val * (1 - f * sat);
  const t = val * (1 - (1 - f) * sat);

  let r: number;
  let g: number;
  let b: number;
  switch (i % 6) {
    case 0:
      r = val;
      g = t;
      b = p;
      break;
    case 1:
      r = q;
      g = val;
      b = p;
      break;
    case 2:
      r = p;
      g = val;
      b = t;
      break;
    case 3:
      r = p;
      g = q;
      b = val;
      break;
    case 4:
      r = t;
      g = p;
      b = val;
      break;
    default:
      r = val;
      g = p;
      b = q;
      break;
  }

  return (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
}

/**
 * Compute the Canvas-renderer fallback tint for any mutation at a given elapsed time (seconds).
 */
export function getCanvasMutationTint(mutationId: MutationId, elapsedSec = 0): number | null {
  const spec = MUTATION_VISUALS[mutationId];
  if (spec.animatedCanvasTint) {
    return hsvToHex((elapsedSec * 0.38) % 1, 0.58, 1.0);
  }
  return spec.canvasTint;
}
