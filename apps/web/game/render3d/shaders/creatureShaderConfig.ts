import {
  MUTATION_BY_ID,
  RARITY_BY_ID,
  SPECIES_BY_ID,
  type MutationId,
  type MutationKey,
  type RarityId,
  type RarityKey,
  type SpeciesId,
} from "shared";
import { RARITY_VISUALS } from "../../render/shaders/constants";

export type CreatureMotionMode3D = "idle" | "belt" | "carry" | "static";

export interface RgbTuple {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface MutationUniformParams {
  readonly mutationId: MutationId;
  readonly key: MutationKey;
  readonly uMutation: number;
  readonly animated: boolean;
}

export interface RarityUniformParams {
  readonly rarityId: RarityId;
  readonly key: RarityKey;
  readonly hasGlow: boolean;
  readonly hasParticles: boolean;
  readonly hasBeam: boolean;
  readonly rimColorHex: number;
  readonly rimColor: RgbTuple;
  readonly rimStrength: number;
  readonly auraAlpha: number;
  readonly auraScale: number;
  readonly ringAlpha: number;
  readonly particleMode: "none" | "orbit" | "sparkle";
  readonly particleCount: number;
  readonly particleColors: readonly number[];
}

export interface CreatureMotionFrame {
  /** Vertical hop offset in scene units (scaled by creature height). */
  readonly offsetY: number;
  /** Horizontal squash/stretch multiplier around 1.0. */
  readonly scaleX: number;
  /** Vertical squash/stretch multiplier around 1.0. */
  readonly scaleY: number;
  /** View-plane Z tilt in radians (used for belt rock & carried wobble). */
  readonly rollRad: number;
}

export interface AtlasFramePixels {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface AtlasDimensions {
  readonly w: number;
  readonly h: number;
}

export interface AtlasUvRect {
  readonly u0: number;
  readonly v0: number;
  readonly uSpan: number;
  readonly vSpan: number;
}

export interface ShowcaseCameraPose {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly lookAtX: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
  readonly azimuthRad: number;
}

export const CREATURE_ALPHA_TEST = 0.14;
export const CREATURE_ATLAS_PADDING_PX = 1.0;

/**
 * Converts a 24-bit integer hex color (`0xRRGGBB`) into normalized `[0, 1]` sRGB channels.
 */
export function hexToRgbTuple(hex: number): RgbTuple {
  const clamped = Math.max(0, Math.min(0xffffff, Math.trunc(hex)));
  return {
    r: ((clamped >> 16) & 0xff) / 255,
    g: ((clamped >> 8) & 0xff) / 255,
    b: (clamped & 0xff) / 255,
  };
}

/**
 * Maps a shared `MutationId` to the shader `uMutation` uniform value and animation flag.
 */
export function getMutationUniformParams(mutationId: MutationId): MutationUniformParams {
  const def = MUTATION_BY_ID[mutationId];
  return {
    mutationId,
    key: def.key,
    uMutation: mutationId,
    animated: mutationId !== 0,
  };
}

/**
 * Maps a shared `RarityId` (via `RARITY_VISUALS`) to 3D rim glow, additive aura,
 * ground ring, vertical beam, and shared particle parameters.
 */
export function getRarityUniformParams(rarityId: RarityId): RarityUniformParams {
  const def = RARITY_BY_ID[rarityId];
  const spec = RARITY_VISUALS[rarityId];

  if (spec.glowColor === null || rarityId === 0) {
    return {
      rarityId,
      key: def.key,
      hasGlow: false,
      hasParticles: false,
      hasBeam: false,
      rimColorHex: 0x000000,
      rimColor: { r: 0, g: 0, b: 0 },
      rimStrength: 0,
      auraAlpha: 0,
      auraScale: 1,
      ringAlpha: 0,
      particleMode: "none",
      particleCount: 0,
      particleColors: [],
    };
  }

  const rimColor = hexToRgbTuple(spec.glowColor);

  if (rarityId === 1) {
    return {
      rarityId,
      key: def.key,
      hasGlow: true,
      hasParticles: false,
      hasBeam: false,
      rimColorHex: spec.glowColor,
      rimColor,
      rimStrength: 0.72,
      auraAlpha: 0.44,
      auraScale: 1.42,
      ringAlpha: 0.48,
      particleMode: "none",
      particleCount: 0,
      particleColors: spec.particleColors,
    };
  }

  if (rarityId === 2) {
    return {
      rarityId,
      key: def.key,
      hasGlow: true,
      hasParticles: spec.hasParticles,
      hasBeam: false,
      rimColorHex: spec.glowColor,
      rimColor,
      rimStrength: 0.88,
      auraAlpha: 0.56,
      auraScale: 1.54,
      ringAlpha: 0.62,
      particleMode: "orbit",
      particleCount: 4,
      particleColors: spec.particleColors,
    };
  }

  return {
    rarityId,
    key: def.key,
    hasGlow: true,
    hasParticles: spec.hasParticles,
    hasBeam: spec.hasBeam,
    rimColorHex: spec.glowColor,
    rimColor,
    rimStrength: 0.84,
    auraAlpha: 0.44,
    auraScale: 1.56,
    ringAlpha: 0.66,
    particleMode: "sparkle",
    particleCount: 5,
    particleColors: spec.particleColors,
  };
}

/**
 * Computes normalized WebGL UV rect (`flipY = true`) for a frame inside `creatures.json`.
 * Applies inner pixel padding so neighboring species cells never bleed during filtering or
 * diamond refraction offsets.
 */
export function computeAtlasFrameRect(
  frame: AtlasFramePixels,
  atlasSize: AtlasDimensions,
  padPx: number = CREATURE_ATLAS_PADDING_PX,
): AtlasUvRect {
  const safePad = Math.max(0, Math.min(padPx, frame.w * 0.25, frame.h * 0.25));
  const u0 = (frame.x + safePad) / atlasSize.w;
  const v0 = 1 - (frame.y + frame.h - safePad) / atlasSize.h;
  const uSpan = (frame.w - safePad * 2) / atlasSize.w;
  const vSpan = (frame.h - safePad * 2) / atlasSize.h;
  return { u0, v0, uSpan, vSpan };
}

/**
 * Computes pure per-frame vertical bob, squash-and-stretch, and roll for a 3D creature.
 * Returns identity rest pose whenever `reducedMotion` is true or `mode === "static"`.
 */
export function computeCreatureMotionFrame(
  mode: CreatureMotionMode3D,
  elapsedSec: number,
  phaseOffsetSec = 0,
  reducedMotion = false,
): CreatureMotionFrame {
  if (reducedMotion || mode === "static") {
    return {
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
      rollRad: 0,
    };
  }

  if (mode === "idle") {
    const t = elapsedSec * 3.1 + phaseOffsetSec;
    const u = 0.5 + 0.5 * Math.sin(t);
    return {
      offsetY: u * 0.06,
      scaleX: 1.042 - u * 0.076,
      scaleY: 0.958 + u * 0.082,
      rollRad: 0,
    };
  }

  if (mode === "belt") {
    const t = elapsedSec * 3.5 + phaseOffsetSec;
    const s = Math.sin(t);
    const u = 0.5 + 0.5 * s;
    return {
      offsetY: u * 0.052,
      scaleX: 1.0 + s * 0.024,
      scaleY: 1.0 - s * 0.024,
      rollRad: Math.sin(elapsedSec * 2.7 + phaseOffsetSec * 1.25) * 0.072,
    };
  }

  // Carry mode: bouncy overhead wobble while carried by a runner
  const t = elapsedSec * 8.4 + phaseOffsetSec;
  const u = 0.5 + 0.5 * Math.sin(t);
  return {
    offsetY: u * 0.135,
    scaleX: 1.088 - u * 0.168,
    scaleY: 0.912 + u * 0.176,
    rollRad: Math.sin(elapsedSec * 5.2 + phaseOffsetSec) * 0.132,
  };
}

/**
 * Deterministic demo mutation assignment for conveyor belt spawns in `/dev/arena3d`.
 * Guarantees every visible belt window showcases Gold, Diamond, and Rainbow alongside None.
 */
export function resolveDemoBeltMutation(spawnIndex: number): MutationId {
  const mod = ((Math.trunc(spawnIndex) % 6) + 6) % 6;
  if (mod === 1) return 1; // gold
  if (mod === 3) return 2; // diamond
  if (mod === 5) return 3; // rainbow
  return 0; // none
}

/**
 * Deterministic demo mutation assignment for arena pedestals so bases showcase mutations too.
 */
export function resolveDemoPedestalMutation(
  baseIndex: number,
  pedestalIndex: number,
): MutationId {
  // Hand-picked showcase slots near the local spawn & locked Cobalt base above the belt
  if (baseIndex === 0 && pedestalIndex === 1) return 1; // gold
  if (baseIndex === 0 && pedestalIndex === 4) return 3; // rainbow
  if (baseIndex === 1 && pedestalIndex === 0) return 2; // diamond (highly visible above belt)
  if (baseIndex === 2 && pedestalIndex === 0) return 1; // gold
  if (baseIndex === 5 && pedestalIndex === 0) return 3; // rainbow
  return 0;
}

/**
 * Returns the canonical species key for a numeric `SpeciesId`.
 */
export function getSpeciesKeyById(speciesId: SpeciesId): string {
  return SPECIES_BY_ID[speciesId].key;
}

/**
 * Detects `prefers-reduced-motion: reduce` safely across browser and headless test environments.
 */
export function detectReducedMotion(
  matchMediaFn?: ((query: string) => { readonly matches: boolean }) | null,
): boolean {
  const fn =
    matchMediaFn !== undefined
      ? matchMediaFn
      : typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? (q: string) => window.matchMedia(q)
        : null;
  if (!fn) return false;
  try {
    return Boolean(fn("(prefers-reduced-motion: reduce)").matches);
  } catch {
    return false;
  }
}

/**
 * Computes the orbiting (or static under reduced motion) camera pose for `/dev/creatures3d`.
 * Frames the 12-species × 4-mutation inspection bay cleanly on both 1280×800 and 375×667.
 */
export function computeShowcaseCameraPose(
  elapsedSec: number,
  aspect: number,
  reducedMotion: boolean,
): ShowcaseCameraPose {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 10;
  // Base azimuth slightly angled for crisp 3D depth; slow continuous orbit unless reduced motion
  const baseAzimuth = 0.14;
  const orbitSpeedRadPerSec = 0.12;
  // Smooth pendulum orbit arc (±26 deg) so all 12×4 labels stay upright and legible
  const azimuthRad = reducedMotion
    ? baseAzimuth
    : baseAzimuth + Math.sin(elapsedSec * orbitSpeedRadPerSec) * 0.45;

  // Frame the 12-species × 4-mutation inspection bay cleanly at 1280×800 and 375×667
  const fovHalfRad = (38 * Math.PI) / 360;
  const tanHalfV = Math.tan(fovHalfRad);
  const tanHalfH = tanHalfV * safeAspect;
  const halfWidthNeeded = safeAspect >= 1.0 ? 12.1 : 12.6;
  const distanceForWidth = halfWidthNeeded / Math.max(0.16, tanHalfH);
  const distance = Math.max(21.5, Math.min(62, distanceForWidth));
  const elevationRad = safeAspect >= 1.0 ? 0.56 : 0.74; // ~32 deg desktop, ~42 deg portrait

  const horiz = Math.cos(elevationRad) * distance;
  const y = Math.sin(elevationRad) * distance + 0.45;
  const x = Math.sin(azimuthRad) * horiz;
  const z = Math.cos(azimuthRad) * horiz;

  return {
    x,
    y,
    z,
    lookAtX: safeAspect >= 1.0 ? -0.35 : -0.95,
    lookAtY: 0.45,
    lookAtZ: safeAspect >= 1.0 ? 0.2 : 0.45,
    azimuthRad,
  };
}
