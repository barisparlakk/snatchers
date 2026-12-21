import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  MUTATIONS,
  RARITIES,
  SPECIES,
  type MutationId,
  type RarityId,
  type SpeciesKey,
} from "../../../packages/shared/dist/index.js";
import { drawBitmapText, measureTextHeight, measureTextWidth } from "./font.ts";
import { decodePng, encodePng, type DecodedPng } from "./png.ts";
import { ALL_VARIANTS, variantFor, type CreatureVariant, type VariantIds } from "./variants.ts";

export const CARD_SIZE = 1024;
export const SPRITE_SIZE = 128;
export const SPRITE_SCALE = 5;
export const MAX_IMAGE_BYTES = 400 * 1024;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SPRITES_DIR = path.resolve(
  __dirname,
  "../../../assets/creatures/normalized",
);

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

// Depot palette tokens mirroring apps/web/game/render/palette.ts (DEPOT_COLORS)
const DEPOT = {
  ink: rgb(0x17, 0x16, 0x2b),
  panel: rgb(0x21, 0x1f, 0x3a),
  asphalt: rgb(0x26, 0x25, 0x3f),
  yardLine: rgb(0x3a, 0x38, 0x58),
  chalk: rgb(0xec, 0xe8, 0xf7),
  chalkMuted: rgb(0xa9, 0xa4, 0xc4),
  sodium: rgb(0xff, 0xb2, 0x3f),
  tagPaper: rgb(0xf4, 0xe7, 0xc8),
  tagPaperEdge: rgb(0xd4, 0xc1, 0x99),
  tagInk: rgb(0x2a, 0x1e, 0x12),
  tagMuted: rgb(0x7c, 0x69, 0x4b),
  tagStamp: rgb(0xa3, 0x16, 0x2b),
} as const;

interface RarityTheme {
  readonly outerFrame: Rgb;
  readonly mainFrame: Rgb;
  readonly innerTrim: Rgb;
  readonly cornerAccent: Rgb;
  readonly glowColor: Rgb | null;
  readonly glowStrength: number;
  readonly rimColor: Rgb;
  readonly rimStrength: number;
  readonly pillBg: Rgb;
  readonly pillText: Rgb;
  readonly pillStripe: Rgb;
  readonly hasParticles: boolean;
  readonly hasBeam: boolean;
  readonly particleColors: readonly Rgb[];
}

// Mirrors apps/web/game/render3d/shaders/rarityVisuals.ts & creatureShaderConfig.ts
const RARITY_THEMES: Readonly<Record<RarityId, RarityTheme>> = {
  0: {
    outerFrame: rgb(0x33, 0x41, 0x55),
    mainFrame: rgb(0x64, 0x74, 0x8b),
    innerTrim: rgb(0x94, 0xa3, 0xb8),
    cornerAccent: rgb(0x94, 0xa3, 0xb8),
    glowColor: null,
    glowStrength: 0,
    rimColor: rgb(0, 0, 0),
    rimStrength: 0,
    pillBg: rgb(0x47, 0x55, 0x69),
    pillText: rgb(0xf8, 0xfa, 0xfc),
    pillStripe: rgb(0x94, 0xa3, 0xb8),
    hasParticles: false,
    hasBeam: false,
    particleColors: [],
  },
  1: {
    outerFrame: rgb(0x03, 0x69, 0xa1),
    mainFrame: rgb(0x38, 0xbd, 0xf8),
    innerTrim: rgb(0x7d, 0xd3, 0xfc),
    cornerAccent: rgb(0xba, 0xe6, 0xfd),
    glowColor: rgb(0x38, 0xbd, 0xf8),
    glowStrength: 0.34,
    rimColor: rgb(0x38, 0xbd, 0xf8),
    rimStrength: 0.72,
    pillBg: rgb(0x03, 0x69, 0xa1),
    pillText: rgb(0xf0, 0xf9, 0xff),
    pillStripe: rgb(0x38, 0xbd, 0xf8),
    hasParticles: false,
    hasBeam: false,
    particleColors: [],
  },
  2: {
    outerFrame: rgb(0x6b, 0x21, 0xa8),
    mainFrame: rgb(0xa8, 0x55, 0xf7),
    innerTrim: rgb(0xd8, 0xb4, 0xfe),
    cornerAccent: rgb(0xe8, 0x79, 0xf9),
    glowColor: rgb(0xa8, 0x55, 0xf7),
    glowStrength: 0.42,
    rimColor: rgb(0xa8, 0x55, 0xf7),
    rimStrength: 0.88,
    pillBg: rgb(0x6b, 0x21, 0xa8),
    pillText: rgb(0xfa, 0xf5, 0xff),
    pillStripe: rgb(0xc0, 0x84, 0xfc),
    hasParticles: true,
    hasBeam: false,
    particleColors: [rgb(0xc0, 0x84, 0xfc), rgb(0xe8, 0x79, 0xf9), rgb(0xf5, 0xd0, 0xfe)],
  },
  3: {
    outerFrame: rgb(0xb4, 0x53, 0x09),
    mainFrame: rgb(0xfa, 0xcc, 0x15),
    innerTrim: rgb(0xfe, 0xf0, 0x8a),
    cornerAccent: rgb(0xff, 0xff, 0xff),
    glowColor: rgb(0xfa, 0xcc, 0x15),
    glowStrength: 0.38,
    rimColor: rgb(0xfa, 0xcc, 0x15),
    rimStrength: 0.84,
    pillBg: rgb(0x92, 0x40, 0x0e),
    pillText: rgb(0xfe, 0xf9, 0xc3),
    pillStripe: rgb(0xfa, 0xcc, 0x15),
    hasParticles: true,
    hasBeam: true,
    particleColors: [
      rgb(0xfe, 0xf0, 0x8a),
      rgb(0xfa, 0xcc, 0x15),
      rgb(0xf5, 0x9e, 0x0b),
      rgb(0xff, 0xff, 0xff),
    ],
  },
};

const RAINBOW_BANDS: readonly Rgb[] = [
  rgb(0xff, 0x54, 0x68),
  rgb(0xff, 0xb2, 0x3f),
  rgb(0xfa, 0xcc, 0x15),
  rgb(0x4a, 0xde, 0x80),
  rgb(0x38, 0xbd, 0xf8),
  rgb(0xc0, 0x84, 0xfc),
];

function rgb(r: number, g: number, b: number): Rgb {
  return { r, g, b };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  const rounded = Math.round(v);
  return rounded < 0 ? 0 : rounded > 255 ? 255 : rounded;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function fract(x: number): number {
  return x - Math.floor(x);
}

function facetHash(px: number, py: number): number {
  return fract(Math.sin(px * 127.1 + py * 311.7) * 43758.5453);
}

function rgb2hsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-10) {
    if (max === r) {
      h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    } else if (max === g) {
      h = ((b - r) / d + 2) / 6;
    } else {
      h = ((r - g) / d + 4) / 6;
    }
  }
  const s = max > 1e-10 ? d / max : 0;
  return [h, s, max];
}

function hsv2rgb(h: number, s: number, v: number): [number, number, number] {
  const hh = fract(h) * 6;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0:
      return [v, t, p];
    case 1:
      return [q, v, p];
    case 2:
      return [p, v, t];
    case 3:
      return [p, q, v];
    case 4:
      return [t, p, v];
    default:
      return [v, p, q];
  }
}

function sampleSprite(
  sprite: DecodedPng,
  u: number,
  v: number,
): [number, number, number, number] {
  const cu = clamp01(u);
  const cv = clamp01(v);
  const x = Math.min(sprite.width - 1, Math.floor(cu * sprite.width));
  // WebGL v=0 is bottom, PNG y=0 is top
  const y = Math.min(sprite.height - 1, Math.floor((1 - cv) * sprite.height));
  const idx = (y * sprite.width + x) * 4;
  return [
    sprite.data[idx]! / 255,
    sprite.data[idx + 1]! / 255,
    sprite.data[idx + 2]! / 255,
    sprite.data[idx + 3]! / 255,
  ];
}

/**
 * Port of applyGoldMutation from apps/web/game/render3d/shaders/creatureBillboardShader.ts.
 */
function applyGoldMutation(
  r: number,
  g: number,
  b: number,
  u: number,
  v: number,
): [number, number, number] {
  const animTime = 0.25;
  const luma = r * 0.299 + g * 0.587 + b * 0.114;
  const [, sat, val] = rgb2hsv(r, g, b);

  const outlineMask = smoothstep(0.08, 0.24, luma);
  const whiteMask = smoothstep(0.86, 0.96, val) * (1 - smoothstep(0.06, 0.24, sat));

  const t1 = smoothstep(0.15, 0.6, luma);
  const t2 = smoothstep(0.58, 0.94, luma);

  let gr = mix(0.68, 0.98, t1);
  let gg = mix(0.42, 0.77, t1);
  let gb = mix(0.06, 0.2, t1);

  gr = mix(gr, 1.0, t2);
  gg = mix(gg, 0.96, t2);
  gb = mix(gb, 0.72, t2);

  gr = mix(gr, r * 1.05, 0.14);
  gg = mix(gg, g * 0.88, 0.14);
  gb = mix(gb, b * 0.42, 0.14);

  const sweepCoord = (u * 1.45 - v * 1.1) * 4.4 - animTime * 2.4;
  const glint = Math.pow(Math.max(0, Math.sin(sweepCoord)), 9) * 0.48 * outlineMask;

  let sr = mix(0.15, gr, outlineMask);
  let sg = mix(0.1, gg, outlineMask);
  let sb = mix(0.04, gb, outlineMask);

  sr = mix(sr, 1.0, whiteMask * 0.78);
  sg = mix(sg, 0.99, whiteMask * 0.78);
  sb = mix(sb, 0.93, whiteMask * 0.78);

  return [
    clamp01(sr + 1.0 * glint),
    clamp01(sg + 0.95 * glint),
    clamp01(sb + 0.72 * glint),
  ];
}

/**
 * Port of applyDiamondMutation from apps/web/game/render3d/shaders/creatureBillboardShader.ts.
 */
function applyDiamondMutation(
  sprite: DecodedPng,
  r: number,
  g: number,
  b: number,
  u: number,
  v: number,
): [number, number, number] {
  const animTime = 0.35;
  const gridX = u * 10.5;
  const gridY = v * 10.5;
  const cellX = Math.floor(gridX);
  const cellY = Math.floor(gridY);
  const localX = gridX - cellX;
  const localY = gridY - cellY;
  const tri = localX + localY <= 1 ? 1 : 0;
  const facetId = facetHash(cellX + tri * 13.7, cellY + tri * 7.3);

  const angle = facetId * 6.28318 + animTime * 0.45;
  const [rr, rg, rb, ra] = sampleSprite(
    sprite,
    u + Math.cos(angle) * 0.0085,
    v + Math.sin(angle) * 0.0085,
  );
  const refR = ra > 0.14 ? rr : r;
  const refG = ra > 0.14 ? rg : g;
  const refB = ra > 0.14 ? rb : b;

  const baseLuma = r * 0.299 + g * 0.587 + b * 0.114;
  const [, baseSat, baseVal] = rgb2hsv(r, g, b);
  const outlineMask = smoothstep(0.08, 0.25, baseLuma);
  const whiteMask = smoothstep(0.86, 0.96, baseVal) * (1 - smoothstep(0.06, 0.24, baseSat));

  const br = mix(r, refR, outlineMask * 0.55);
  const bg = mix(g, refG, outlineMask * 0.55);
  const bb = mix(b, refB, outlineMask * 0.55);
  const luma = br * 0.299 + bg * 0.587 + bb * 0.114;

  const pulse = 0.5 + 0.5 * Math.sin(animTime * 3.2 + facetId * 6.28318);
  const facetLight = mix(-0.13, 0.21, facetId) + Math.pow(pulse, 6) * 0.32;

  const t1 = smoothstep(0.16, 0.64, luma);
  const t2 = smoothstep(0.6, 0.94, luma);

  let cr = mix(0.22, 0.6, t1);
  let cg = mix(0.6, 0.92, t1);
  let cb = mix(0.88, 1.0, t1);

  cr = mix(cr, 0.96, t2);
  cg = mix(cg, 0.99, t2);
  cb = mix(cb, 1.0, t2);

  cr = mix(cr, br * 0.75, 0.14);
  cg = mix(cg, bg * 0.95, 0.14);
  cb = mix(cb, bb * 1.15, 0.14);

  const prismR = 0.08 * Math.sin(facetId * 12 + animTime * 1.8);
  const prismG = 0.04 * Math.cos(facetId * 9 - animTime * 1.4);
  const prismB = 0.1 * Math.sin(facetId * 15 + 2.0);

  const wave = Math.sin(u * 5.2 + v * 4.6 - animTime * 3.1);
  const sparkle = Math.pow(Math.max(0, wave), 13) * (facetId >= 0.58 ? 1 : 0) * 0.68;

  let sr = mix(0.08, cr + facetLight + prismR, outlineMask);
  let sg = mix(0.14, cg + facetLight + prismG, outlineMask);
  let sb = mix(0.26, cb + facetLight + prismB, outlineMask);

  sr = mix(sr, 0.99, whiteMask * 0.82);
  sg = mix(sg, 1.0, whiteMask * 0.82);
  sb = mix(sb, 1.0, whiteMask * 0.82);

  const add = sparkle * outlineMask;
  return [clamp01(sr + add), clamp01(sg + add), clamp01(sb + add)];
}

/**
 * Port of applyRainbowMutation from apps/web/game/render3d/shaders/creatureBillboardShader.ts.
 */
function applyRainbowMutation(
  r: number,
  g: number,
  b: number,
  u: number,
  v: number,
): [number, number, number] {
  const animTime = 0.15;
  const [hue, sat, val] = rgb2hsv(r, g, b);
  const outlineMask = smoothstep(0.1, 0.28, val);
  const whiteMask = smoothstep(0.86, 0.96, val) * (1 - smoothstep(0.06, 0.24, sat));

  const spatialWave = u * 0.72 + v * 0.44;
  const shiftedHue = fract(hue * 0.32 + spatialWave - animTime * 0.36);
  const boostedSat = clamp01(Math.min(Math.max(sat, 0.72), 0.92));
  const boostedVal = clamp01(mix(val, 0.95, 0.24));

  const [pr, pg, pb] = hsv2rgb(shiftedHue, boostedSat, boostedVal);
  const blend = outlineMask * (1 - whiteMask);
  const shimmer = 0.06 * (0.5 + 0.5 * Math.sin(animTime * 4.4 + spatialWave * 6.28318));
  const add = shimmer * outlineMask;

  return [
    clamp01(mix(r, pr, blend) + add),
    clamp01(mix(g, pg, blend) + add),
    clamp01(mix(b, pb, blend) + add),
  ];
}

function computeSilhouetteRimMask(sprite: DecodedPng, u: number, v: number): number {
  const r = 0.032;
  let minAlpha = 1;
  const offsets: readonly [number, number][] = [
    [r, 0],
    [-r, 0],
    [0, r],
    [0, -r],
    [r * 0.7, r * 0.7],
    [-r * 0.7, r * 0.7],
  ];
  for (const [du, dv] of offsets) {
    const [, , , a] = sampleSprite(sprite, u + du, v + dv);
    if (a < minAlpha) minAlpha = a;
  }
  return 1 - smoothstep(0.18, 0.82, minAlpha);
}

/**
 * Produces the shaded 128x128 creature sprite with mutation shader and rarity
 * silhouette rim highlight applied.
 */
function shadeCreatureSprite(
  sprite: DecodedPng,
  rarityId: RarityId,
  mutationId: MutationId,
): Uint8Array {
  const out = new Uint8Array(sprite.width * sprite.height * 4);
  const rarityTheme = RARITY_THEMES[rarityId];
  const rimR = rarityTheme.rimColor.r / 255;
  const rimG = rarityTheme.rimColor.g / 255;
  const rimB = rarityTheme.rimColor.b / 255;

  for (let y = 0; y < sprite.height; y += 1) {
    const v = 1 - (y + 0.5) / sprite.height;
    for (let x = 0; x < sprite.width; x += 1) {
      const idx = (y * sprite.width + x) * 4;
      const alphaByte = sprite.data[idx + 3]!;
      if (alphaByte === 0) continue;

      const u = (x + 0.5) / sprite.width;
      const baseR = sprite.data[idx]! / 255;
      const baseG = sprite.data[idx + 1]! / 255;
      const baseB = sprite.data[idx + 2]! / 255;

      let rr = baseR;
      let rg = baseG;
      let rb = baseB;

      if (mutationId === 1) {
        [rr, rg, rb] = applyGoldMutation(baseR, baseG, baseB, u, v);
      } else if (mutationId === 2) {
        [rr, rg, rb] = applyDiamondMutation(sprite, baseR, baseG, baseB, u, v);
      } else if (mutationId === 3) {
        [rr, rg, rb] = applyRainbowMutation(baseR, baseG, baseB, u, v);
      }

      if (rarityTheme.rimStrength > 0.001 && alphaByte >= 36) {
        const rimMask = computeSilhouetteRimMask(sprite, u, v);
        const rimBoost = rimMask * rarityTheme.rimStrength * 0.75 * 0.92;
        rr = clamp01(rr + rimR * rimBoost);
        rg = clamp01(rg + rimG * rimBoost);
        rb = clamp01(rb + rimB * rimBoost);
      }

      out[idx] = clampByte(rr * 255);
      out[idx + 1] = clampByte(rg * 255);
      out[idx + 2] = clampByte(rb * 255);
      out[idx + 3] = alphaByte;
    }
  }

  return out;
}

// --- Low-level pixel drawing primitives --------------------------------------

function fillRect(
  buf: Uint8Array,
  width: number,
  height: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  color: Rgb,
  alpha = 1,
): void {
  const x0 = Math.max(0, Math.round(rx));
  const y0 = Math.max(0, Math.round(ry));
  const x1 = Math.min(width, Math.round(rx + rw));
  const y1 = Math.min(height, Math.round(ry + rh));
  if (x0 >= x1 || y0 >= y1 || alpha <= 0) return;

  if (alpha >= 1) {
    for (let y = y0; y < y1; y += 1) {
      let idx = (y * width + x0) * 4;
      for (let x = x0; x < x1; x += 1) {
        buf[idx] = color.r;
        buf[idx + 1] = color.g;
        buf[idx + 2] = color.b;
        buf[idx + 3] = 255;
        idx += 4;
      }
    }
    return;
  }

  const inv = 1 - alpha;
  for (let y = y0; y < y1; y += 1) {
    let idx = (y * width + x0) * 4;
    for (let x = x0; x < x1; x += 1) {
      buf[idx] = clampByte(color.r * alpha + buf[idx]! * inv);
      buf[idx + 1] = clampByte(color.g * alpha + buf[idx + 1]! * inv);
      buf[idx + 2] = clampByte(color.b * alpha + buf[idx + 2]! * inv);
      buf[idx + 3] = 255;
      idx += 4;
    }
  }
}

function strokeRect(
  buf: Uint8Array,
  width: number,
  height: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  thickness: number,
  color: Rgb,
  alpha = 1,
): void {
  fillRect(buf, width, height, rx, ry, rw, thickness, color, alpha);
  fillRect(buf, width, height, rx, ry + rh - thickness, rw, thickness, color, alpha);
  fillRect(buf, width, height, rx, ry + thickness, thickness, rh - thickness * 2, color, alpha);
  fillRect(
    buf,
    width,
    height,
    rx + rw - thickness,
    ry + thickness,
    thickness,
    rh - thickness * 2,
    color,
    alpha,
  );
}

function blendPixel(
  buf: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: Rgb,
  alpha: number,
): void {
  if (x < 0 || x >= width || y < 0 || y >= height || alpha <= 0) return;
  const idx = (y * width + x) * 4;
  if (alpha >= 1) {
    buf[idx] = color.r;
    buf[idx + 1] = color.g;
    buf[idx + 2] = color.b;
    buf[idx + 3] = 255;
    return;
  }
  const inv = 1 - alpha;
  buf[idx] = clampByte(color.r * alpha + buf[idx]! * inv);
  buf[idx + 1] = clampByte(color.g * alpha + buf[idx + 1]! * inv);
  buf[idx + 2] = clampByte(color.b * alpha + buf[idx + 2]! * inv);
  buf[idx + 3] = 255;
}

function fillCircle(
  buf: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  color: Rgb,
  alpha = 1,
): void {
  const r2 = radius * radius;
  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(width - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(height - 1, Math.ceil(cy + radius));
  for (let y = y0; y <= y1; y += 1) {
    const dy = y - cy;
    for (let x = x0; x <= x1; x += 1) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        blendPixel(buf, width, height, x, y, color, alpha);
      }
    }
  }
}

function drawDiamond(
  buf: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  color: Rgb,
  alpha = 1,
): void {
  for (let dy = -radius; dy <= radius; dy += 1) {
    const span = radius - Math.abs(dy);
    fillRect(buf, width, height, cx - span, cy + dy, span * 2 + 1, 1, color, alpha);
  }
}

function drawStarSparkle(
  buf: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  arm: number,
  color: Rgb,
): void {
  // Crisp 4-point star glint
  fillRect(buf, width, height, cx - arm, cy - 1, arm * 2 + 1, 3, color, 0.9);
  fillRect(buf, width, height, cx - 1, cy - arm, 3, arm * 2 + 1, color, 0.9);
  drawDiamond(buf, width, height, cx, cy, Math.max(2, Math.floor(arm * 0.42)), color, 1);
}

/**
 * Draws the reusable 1024x1024 depot-night background + rarity frame for a
 * given RarityId. Cached so rendering all 192 variants is fast and consistent.
 */
function createRarityBackdrop(rarityId: RarityId): Uint8Array {
  const canvas = new Uint8Array(CARD_SIZE * CARD_SIZE * 4);
  const theme = RARITY_THEMES[rarityId];

  // Outer depot ink surround
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 0, 0, CARD_SIZE, CARD_SIZE, DEPOT.ink);

  // Outer frame rail
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 20, 20, CARD_SIZE - 40, CARD_SIZE - 40, theme.outerFrame);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 28, 28, CARD_SIZE - 56, CARD_SIZE - 56, theme.mainFrame);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 38, 38, CARD_SIZE - 76, CARD_SIZE - 76, theme.innerTrim);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 42, 42, CARD_SIZE - 84, CARD_SIZE - 84, DEPOT.panel);

  // Corner brackets / rivets scaled by rarity tier
  const cornerLen = rarityId === 3 ? 64 : rarityId === 2 ? 52 : rarityId === 1 ? 42 : 30;
  const cornerThick = rarityId >= 2 ? 10 : 6;
  const corners: readonly [number, number, number, number][] = [
    [24, 24, 1, 1],
    [CARD_SIZE - 24, 24, -1, 1],
    [24, CARD_SIZE - 24, 1, -1],
    [CARD_SIZE - 24, CARD_SIZE - 24, -1, -1],
  ];
  for (const [cx, cy, dx, dy] of corners) {
    const hx = dx > 0 ? cx : cx - cornerLen;
    const hy = dy > 0 ? cy : cy - cornerThick;
    const vx = dx > 0 ? cx : cx - cornerThick;
    const vy = dy > 0 ? cy : cy - cornerLen;
    fillRect(canvas, CARD_SIZE, CARD_SIZE, hx, hy, cornerLen, cornerThick, theme.cornerAccent);
    fillRect(canvas, CARD_SIZE, CARD_SIZE, vx, vy, cornerThick, cornerLen, theme.cornerAccent);
    if (rarityId === 3) {
      fillRect(
        canvas,
        CARD_SIZE,
        CARD_SIZE,
        dx > 0 ? cx + 14 : cx - 22,
        dy > 0 ? cy + 14 : cy - 22,
        8,
        8,
        DEPOT.ink,
      );
    }
  }

  // Showcase bay interior (asphalt night yard floor)
  const bayX = 56;
  const bayY = 56;
  const bayW = CARD_SIZE - 112; // 912
  const bayH = 670; // 56..726
  fillRect(canvas, CARD_SIZE, CARD_SIZE, bayX, bayY, bayW, bayH, DEPOT.asphalt);

  // Subtle depot night-shift yard lines (subtle architectural structure)
  for (let y = bayY + 56; y < bayY + bayH - 40; y += 64) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, bayX + 16, y, bayW - 32, 2, DEPOT.yardLine, 0.32);
  }
  for (let x = bayX + 64; x < bayX + bayW - 40; x += 96) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, x, bayY + 16, 2, bayH - 64, DEPOT.yardLine, 0.22);
  }

  // Lower deck horizon strip inside the bay
  fillRect(canvas, CARD_SIZE, CARD_SIZE, bayX, 654, bayW, 72, DEPOT.panel);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, bayX, 654, bayW, 4, DEPOT.yardLine);

  // Legendary vertical gold spotlight beam
  if (theme.hasBeam && theme.glowColor) {
    const beamLeft = 240;
    const beamRight = 784;
    const beamCenter = 512;
    const halfSpan = (beamRight - beamLeft) / 2;
    for (let y = bayY; y < bayY + bayH; y += 1) {
      const vertFade = 0.85 + 0.15 * (1 - (y - bayY) / bayH);
      for (let x = beamLeft; x <= beamRight; x += 1) {
        const dist = Math.abs(x - beamCenter) / halfSpan;
        const beamAlpha = Math.pow(Math.cos(dist * Math.PI * 0.5), 1.8) * 0.32 * vertFade;
        if (beamAlpha > 0.004) {
          blendPixel(canvas, CARD_SIZE, CARD_SIZE, x, y, theme.glowColor, beamAlpha);
        }
      }
    }
    // Crisp bright inner core column
    for (let y = bayY; y < bayY + bayH; y += 1) {
      for (let x = 404; x <= 620; x += 1) {
        const dist = Math.abs(x - 512) / 108;
        const coreAlpha = Math.pow(Math.cos(dist * Math.PI * 0.5), 2.2) * 0.22;
        if (coreAlpha > 0.004) {
          blendPixel(canvas, CARD_SIZE, CARD_SIZE, x, y, theme.innerTrim, coreAlpha);
        }
      }
    }
  }

  // Rarity radial lamp-pool halo behind the creature
  if (theme.glowColor && theme.glowStrength > 0) {
    const cx = 512;
    const cy = 412;
    const maxR = rarityId === 3 ? 380 : rarityId === 2 ? 360 : 325;
    const x0 = Math.max(bayX, cx - maxR);
    const x1 = Math.min(bayX + bayW - 1, cx + maxR);
    const y0 = Math.max(bayY, cy - maxR);
    const y1 = Math.min(bayY + bayH - 1, cy + maxR);

    for (let y = y0; y <= y1; y += 1) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x += 1) {
        const dx = x - cx;
        const dist = Math.sqrt(dx * dx + dy * dy) / maxR;
        if (dist >= 1) continue;
        const falloff = Math.pow(1 - dist, 2.1);
        const alpha = falloff * theme.glowStrength;
        if (alpha > 0.004) {
          blendPixel(canvas, CARD_SIZE, CARD_SIZE, x, y, theme.glowColor, alpha);
        }
      }
    }
  }

  // Deterministic rarity particles (Epic orbiting diamonds, Legendary star glints)
  if (theme.hasParticles && theme.particleColors.length > 0) {
    if (rarityId === 2) {
      const epicCoords: readonly [number, number, number][] = [
        [152, 224, 12],
        [870, 210, 14],
        [128, 412, 10],
        [894, 392, 12],
        [176, 566, 13],
        [848, 548, 11],
        [244, 152, 8],
        [784, 148, 9],
        [168, 314, 7],
        [858, 476, 8],
      ];
      epicCoords.forEach(([px, py, rad], idx) => {
        const col = theme.particleColors[idx % theme.particleColors.length]!;
        drawDiamond(canvas, CARD_SIZE, CARD_SIZE, px, py, rad, col, 0.85);
        drawDiamond(canvas, CARD_SIZE, CARD_SIZE, px, py, Math.max(2, rad - 5), DEPOT.chalk, 0.9);
      });
    } else if (rarityId === 3) {
      const legCoords: readonly [number, number, number][] = [
        [150, 200, 18],
        [876, 188, 20],
        [124, 380, 15],
        [898, 368, 16],
        [174, 546, 17],
        [844, 538, 16],
        [268, 144, 12],
        [756, 144, 12],
        [214, 294, 10],
        [812, 274, 11],
        [232, 466, 10],
        [794, 458, 10],
      ];
      legCoords.forEach(([px, py, arm], idx) => {
        const col = theme.particleColors[idx % theme.particleColors.length]!;
        drawStarSparkle(canvas, CARD_SIZE, CARD_SIZE, px, py, arm, col);
      });
    }
  }

  // Creature pedestal pad (grounded under feet at y=680)
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 256, 678, 512, 28, DEPOT.ink);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 268, 674, 488, 14, DEPOT.yardLine);
  const rimStripe = theme.glowColor ?? theme.innerTrim;
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 280, 674, 464, 6, rimStripe);

  // Crisp inner bay outline
  strokeRect(canvas, CARD_SIZE, CARD_SIZE, bayX, bayY, bayW, bayH, 4, theme.outerFrame);

  // Lower separator rail between showcase bay and shipping-tag plate
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 56, 728, 912, 4, theme.mainFrame, 0.6);

  return canvas;
}

const BACKDROP_CACHE = new Map<RarityId, Uint8Array>();

function getRarityBackdrop(rarityId: RarityId): Uint8Array {
  let cached = BACKDROP_CACHE.get(rarityId);
  if (!cached) {
    cached = createRarityBackdrop(rarityId);
    BACKDROP_CACHE.set(rarityId, cached);
  }
  return cached;
}

/**
 * Nearest-neighbor integer upscaling of the 128x128 shaded sprite onto the
 * 1024x1024 canvas (exact 5x5 pixel blocks, zero blur).
 */
function blitSpriteIntegerScaled(
  canvas: Uint8Array,
  spriteRgba: Uint8Array,
  dstX: number,
  dstY: number,
  scale: number,
): void {
  for (let sy = 0; sy < SPRITE_SIZE; sy += 1) {
    for (let sx = 0; sx < SPRITE_SIZE; sx += 1) {
      const sIdx = (sy * SPRITE_SIZE + sx) * 4;
      const saByte = spriteRgba[sIdx + 3]!;
      if (saByte === 0) continue;

      const sr = spriteRgba[sIdx]!;
      const sg = spriteRgba[sIdx + 1]!;
      const sb = spriteRgba[sIdx + 2]!;
      const px0 = dstX + sx * scale;
      const py0 = dstY + sy * scale;

      if (saByte === 255) {
        for (let oy = 0; oy < scale; oy += 1) {
          const py = py0 + oy;
          if (py < 0 || py >= CARD_SIZE) continue;
          let dIdx = (py * CARD_SIZE + px0) * 4;
          for (let ox = 0; ox < scale; ox += 1) {
            const px = px0 + ox;
            if (px >= 0 && px < CARD_SIZE) {
              canvas[dIdx] = sr;
              canvas[dIdx + 1] = sg;
              canvas[dIdx + 2] = sb;
              canvas[dIdx + 3] = 255;
            }
            dIdx += 4;
          }
        }
      } else {
        const sa = saByte / 255;
        const inv = 1 - sa;
        for (let oy = 0; oy < scale; oy += 1) {
          const py = py0 + oy;
          if (py < 0 || py >= CARD_SIZE) continue;
          let dIdx = (py * CARD_SIZE + px0) * 4;
          for (let ox = 0; ox < scale; ox += 1) {
            const px = px0 + ox;
            if (px >= 0 && px < CARD_SIZE) {
              canvas[dIdx] = clampByte(sr * sa + canvas[dIdx]! * inv);
              canvas[dIdx + 1] = clampByte(sg * sa + canvas[dIdx + 1]! * inv);
              canvas[dIdx + 2] = clampByte(sb * sa + canvas[dIdx + 2]! * inv);
              canvas[dIdx + 3] = 255;
            }
            dIdx += 4;
          }
        }
      }
    }
  }
}

/**
 * Draws a top-right mutation badge inside the showcase bay so Gold, Diamond,
 * and Rainbow variants stand out immediately at both full and thumbnail sizes.
 */
function drawTopBayChrome(canvas: Uint8Array, variant: CreatureVariant): void {
  // Left bay stencil serial: "BAY // 00".."BAY // 11"
  const serial = `BAY // ${String(variant.speciesId).padStart(2, "0")}`;
  drawBitmapText(
    canvas,
    CARD_SIZE,
    CARD_SIZE,
    serial,
    78,
    76,
    2,
    DEPOT.chalkMuted.r,
    DEPOT.chalkMuted.g,
    DEPOT.chalkMuted.b,
  );

  // Right mutation ribbon/pill
  const mutLabel = variant.mutationId === 0 ? "STANDARD" : variant.mutation.name.toUpperCase();
  const scale = 3;
  const textW = measureTextWidth(mutLabel, scale);
  const textH = measureTextHeight(scale);
  const iconPad = variant.mutationId === 0 ? 0 : 28;
  const pillW = textW + 32 + iconPad;
  const pillH = textH + 18;
  const pillX = 948 - pillW;
  const pillY = 68;

  if (variant.mutationId === 0) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, DEPOT.panel, 0.9);
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, 3, DEPOT.yardLine);
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutLabel,
      pillX + 16,
      pillY + 9,
      scale,
      DEPOT.chalkMuted.r,
      DEPOT.chalkMuted.g,
      DEPOT.chalkMuted.b,
    );
  } else if (variant.mutationId === 1) {
    // Gold mutation banner
    fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, rgb(0x45, 0x1a, 0x03));
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, 4, rgb(0xfa, 0xcc, 0x15));
    fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX + 14, pillY + 13, 18, 18, rgb(0xfa, 0xcc, 0x15));
    fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX + 18, pillY + 17, 10, 10, rgb(0xfe, 0xf0, 0x8a));
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutLabel,
      pillX + 16 + iconPad,
      pillY + 9,
      scale,
      0xfe,
      0xf9,
      0xc3,
    );
  } else if (variant.mutationId === 2) {
    // Diamond mutation banner
    fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, rgb(0x08, 0x2f, 0x49));
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, 4, rgb(0x7d, 0xd3, 0xfc));
    drawDiamond(canvas, CARD_SIZE, CARD_SIZE, pillX + 23, pillY + Math.floor(pillH / 2), 11, rgb(0x7d, 0xd3, 0xfc));
    drawDiamond(canvas, CARD_SIZE, CARD_SIZE, pillX + 23, pillY + Math.floor(pillH / 2), 5, rgb(0xff, 0xff, 0xff));
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutLabel,
      pillX + 16 + iconPad,
      pillY + 9,
      scale,
      0xe0,
      0xf2,
      0xfe,
    );
  } else {
    // Rainbow mutation banner
    fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, DEPOT.ink);
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, pillX, pillY, pillW, pillH, 4, DEPOT.chalk);
    const bandW = Math.ceil(pillW / RAINBOW_BANDS.length);
    for (let i = 0; i < RAINBOW_BANDS.length; i += 1) {
      const bx = pillX + i * bandW;
      const bw = Math.min(bandW, pillX + pillW - bx);
      fillRect(canvas, CARD_SIZE, CARD_SIZE, bx, pillY, bw, 5, RAINBOW_BANDS[i]!);
      fillRect(canvas, CARD_SIZE, CARD_SIZE, bx, pillY + pillH - 5, bw, 5, RAINBOW_BANDS[i]!);
    }
    // Mini 6-stripe spectrum swatch icon
    for (let i = 0; i < RAINBOW_BANDS.length; i += 1) {
      fillRect(canvas, CARD_SIZE, CARD_SIZE, pillX + 14 + i * 3, pillY + 13, 3, 18, RAINBOW_BANDS[i]!);
    }
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutLabel,
      pillX + 16 + iconPad,
      pillY + 9,
      scale,
      0xff,
      0xff,
      0xff,
    );
  }
}

/**
 * Draws the notched cream-paper shipping-tag plate with punched eyelet, species
 * name, rarity pill, mutation stamp, and deterministic variant barcode.
 */
function drawShippingTagPlate(canvas: Uint8Array, variant: CreatureVariant): void {
  const tagX = 68;
  const tagY = 746;
  const tagW = 888; // 68..956
  const tagH = 210; // 746..956
  const notch = 44;

  // Fill notched tag body scanline-by-scanline (clipped left corners like a freight tag)
  for (let row = 0; row < tagH; row += 1) {
    const py = tagY + row;
    let leftInset = 0;
    if (row < notch) {
      leftInset = notch - row;
    } else if (row >= tagH - notch) {
      leftInset = row - (tagH - notch) + 1;
    }
    const xStart = tagX + leftInset;
    const xEnd = tagX + tagW;

    // Outer 4px ink border + inner cream paper fill
    const isTopBottomBorder = row < 4 || row >= tagH - 4;
    for (let px = xStart; px < xEnd; px += 1) {
      const isLeftRightBorder = px < xStart + 5 || px >= xEnd - 4;
      const col = isTopBottomBorder || isLeftRightBorder ? DEPOT.tagInk : DEPOT.tagPaper;
      const idx = (py * CARD_SIZE + px) * 4;
      canvas[idx] = col.r;
      canvas[idx + 1] = col.g;
      canvas[idx + 2] = col.b;
      canvas[idx + 3] = 255;
    }
  }

  // Subtle recessed interior rule frame on paper
  strokeRect(canvas, CARD_SIZE, CARD_SIZE, tagX + 82, tagY + 12, tagW - 94, tagH - 24, 2, DEPOT.tagPaperEdge);

  // Punched eyelet in left notch + short tie string
  const eyeX = tagX + 46;
  const eyeY = tagY + Math.floor(tagH / 2);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, 42, eyeY - 3, eyeX - 42, 6, DEPOT.sodium);
  fillCircle(canvas, CARD_SIZE, CARD_SIZE, eyeX, eyeY, 21, DEPOT.tagInk);
  fillCircle(canvas, CARD_SIZE, CARD_SIZE, eyeX, eyeY, 17, DEPOT.tagPaperEdge);
  fillCircle(canvas, CARD_SIZE, CARD_SIZE, eyeX, eyeY, 12, DEPOT.ink);

  // Vertical dashed perforation separating label from barcode strip
  const perfX = 842;
  for (let py = tagY + 16; py < tagY + tagH - 16; py += 12) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, perfX, py, 3, 6, DEPOT.tagMuted);
  }

  // Deterministic vertical barcode derived from (speciesId, rarityId, mutationId)
  const codeValue =
    ((variant.speciesId + 1) << 12) ^
    ((variant.rarityId + 3) << 8) ^
    ((variant.mutationId + 5) << 4) ^
    0x5a3c;
  const bcX = 860;
  const bcW = 74;
  let bcY = tagY + 24;
  for (let bit = 0; bit < 22; bit += 1) {
    const hashBit = ((codeValue >> (bit % 16)) ^ (bit * 7 + variant.speciesId)) & 3;
    const barH = hashBit === 0 ? 3 : hashBit === 1 ? 5 : hashBit === 2 ? 7 : 4;
    if (bcY + barH > tagY + tagH - 22) break;
    fillRect(canvas, CARD_SIZE, CARD_SIZE, bcX, bcY, bcW, barH, DEPOT.tagInk);
    bcY += barH + (bit % 3 === 0 ? 4 : 3);
  }

  // Species display name (large crisp 5x bold condensed text in tag ink)
  const nameX = 166;
  const nameY = 772;
  drawBitmapText(
    canvas,
    CARD_SIZE,
    CARD_SIZE,
    variant.species.name,
    nameX,
    nameY,
    5,
    DEPOT.tagInk.r,
    DEPOT.tagInk.g,
    DEPOT.tagInk.b,
  );

  // Horizontal divider under species name
  fillRect(canvas, CARD_SIZE, CARD_SIZE, nameX, 836, 656, 4, DEPOT.tagInk, 0.25);

  // Rarity pill on bottom-left of shipping tag
  const rarityTheme = RARITY_THEMES[variant.rarityId];
  const rarityText = variant.rarity.name.toUpperCase();
  const badgeScale = 4;
  const rarityTextW = measureTextWidth(rarityText, badgeScale);
  const badgeTextH = measureTextHeight(badgeScale);
  const pillH = badgeTextH + 28; // 64 px
  const rarityPillW = rarityTextW + 32;
  const rowY = 858;

  fillRect(canvas, CARD_SIZE, CARD_SIZE, nameX, rowY, rarityPillW, pillH, rarityTheme.pillBg);
  fillRect(canvas, CARD_SIZE, CARD_SIZE, nameX, rowY, rarityPillW, 7, rarityTheme.pillStripe);
  strokeRect(canvas, CARD_SIZE, CARD_SIZE, nameX, rowY, rarityPillW, pillH, 3, DEPOT.tagInk);
  drawBitmapText(
    canvas,
    CARD_SIZE,
    CARD_SIZE,
    rarityText,
    nameX + 16,
    rowY + 16,
    badgeScale,
    rarityTheme.pillText.r,
    rarityTheme.pillText.g,
    rarityTheme.pillText.b,
  );

  // Mutation stamp next to rarity pill
  const mutX = nameX + rarityPillW + 20;
  const mutText = variant.mutationId === 0 ? "NONE" : variant.mutation.name.toUpperCase();
  const mutTextW = measureTextWidth(mutText, badgeScale);
  const mutPillW = mutTextW + 32;

  if (variant.mutationId === 0) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, DEPOT.tagPaper);
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, 3, DEPOT.tagMuted);
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutText,
      mutX + 16,
      rowY + 16,
      badgeScale,
      DEPOT.tagMuted.r,
      DEPOT.tagMuted.g,
      DEPOT.tagMuted.b,
    );
  } else if (variant.mutationId === 1) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, rgb(0xfe, 0xf3, 0xc7));
    fillRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, 7, rgb(0xfa, 0xcc, 0x15));
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, 4, rgb(0xb4, 0x53, 0x09));
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutText,
      mutX + 16,
      rowY + 16,
      badgeScale,
      0x78,
      0x35,
      0x0f,
    );
  } else if (variant.mutationId === 2) {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, rgb(0xe0, 0xf2, 0xfe));
    fillRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, 7, rgb(0x38, 0xbd, 0xf8));
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, 4, rgb(0x03, 0x69, 0xa1));
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutText,
      mutX + 16,
      rowY + 16,
      badgeScale,
      0x0c,
      0x4a,
      0x6e,
    );
  } else {
    fillRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, DEPOT.ink);
    const segW = Math.ceil(mutPillW / RAINBOW_BANDS.length);
    for (let i = 0; i < RAINBOW_BANDS.length; i += 1) {
      const bx = mutX + i * segW;
      const bw = Math.min(segW, mutX + mutPillW - bx);
      fillRect(canvas, CARD_SIZE, CARD_SIZE, bx, rowY, bw, 7, RAINBOW_BANDS[i]!);
      fillRect(canvas, CARD_SIZE, CARD_SIZE, bx, rowY + pillH - 7, bw, 7, RAINBOW_BANDS[i]!);
    }
    strokeRect(canvas, CARD_SIZE, CARD_SIZE, mutX, rowY, mutPillW, pillH, 3, DEPOT.tagInk);
    drawBitmapText(
      canvas,
      CARD_SIZE,
      CARD_SIZE,
      mutText,
      mutX + 16,
      rowY + 16,
      badgeScale,
      0xff,
      0xff,
      0xff,
    );
  }
}

export interface SpriteCache {
  load(speciesKey: SpeciesKey): DecodedPng;
}

export function createSpriteCache(spritesDir: string = DEFAULT_SPRITES_DIR): SpriteCache {
  const cache = new Map<SpeciesKey, DecodedPng>();
  return {
    load(speciesKey: SpeciesKey): DecodedPng {
      let decoded = cache.get(speciesKey);
      if (!decoded) {
        const spritePath = path.join(spritesDir, `${speciesKey}.png`);
        decoded = decodePng(readFileSync(spritePath));
        if (decoded.width !== SPRITE_SIZE || decoded.height !== SPRITE_SIZE) {
          throw new Error(
            `Expected ${SPRITE_SIZE}x${SPRITE_SIZE} sprite for "${speciesKey}", got ${decoded.width}x${decoded.height}.`,
          );
        }
        cache.set(speciesKey, decoded);
      }
      return decoded;
    },
  };
}

const DEFAULT_SPRITE_CACHE = createSpriteCache(DEFAULT_SPRITES_DIR);

export interface RenderVariantOptions {
  readonly spritesDir?: string;
  readonly spriteCache?: SpriteCache;
  readonly compressionLevel?: number;
}

export interface RenderedVariantFrame {
  readonly variant: CreatureVariant;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

function normalizeVariant(input: CreatureVariant | VariantIds): CreatureVariant {
  if ("key" in input) {
    return variantFor({
      speciesId: input.speciesId,
      rarityId: input.rarityId,
      mutationId: input.mutationId,
    });
  }
  return variantFor(input);
}

/**
 * Renders the 1024x1024 RGBA pixel buffer for a single creature variant.
 * Deterministic: identical inputs produce byte-identical RGBA buffers.
 */
export function renderVariantRgba(
  variantInput: CreatureVariant | VariantIds,
  options: RenderVariantOptions = {},
): RenderedVariantFrame {
  const variant = normalizeVariant(variantInput);
  const spriteCache =
    options.spriteCache ??
    (options.spritesDir ? createSpriteCache(options.spritesDir) : DEFAULT_SPRITE_CACHE);

  const sprite = spriteCache.load(variant.speciesKey);
  const shadedSprite = shadeCreatureSprite(sprite, variant.rarityId, variant.mutationId);

  const canvas = new Uint8Array(CARD_SIZE * CARD_SIZE * 4);
  canvas.set(getRarityBackdrop(variant.rarityId));

  const scaledSize = SPRITE_SIZE * SPRITE_SCALE; // 640
  const spriteX = Math.floor((CARD_SIZE - scaledSize) / 2); // 192
  const spriteY = 80; // feet (y=120 in 128px sprite) land cleanly at y=680 on the pedestal
  blitSpriteIntegerScaled(canvas, shadedSprite, spriteX, spriteY, SPRITE_SCALE);

  drawTopBayChrome(canvas, variant);
  drawShippingTagPlate(canvas, variant);

  return {
    variant,
    width: CARD_SIZE,
    height: CARD_SIZE,
    rgba: canvas,
  };
}

/**
 * Renders a deterministic 1024x1024 PNG Buffer for a creature variant.
 */
export function renderVariantPng(
  variantInput: CreatureVariant | VariantIds,
  options: RenderVariantOptions = {},
): Buffer {
  const frame = renderVariantRgba(variantInput, options);
  return encodePng(frame.width, frame.height, frame.rgba, {
    level: options.compressionLevel ?? 6,
  });
}

/**
 * Clean 4x4 box-filter downscale of a 1024x1024 RGBA buffer to a 256x256 tile
 * for the contact sheet.
 */
export function downsampleCardToTile(
  cardRgba: Uint8Array,
  tileSize: number,
): Uint8Array {
  if (CARD_SIZE % tileSize !== 0) {
    throw new Error(`tileSize (${tileSize}) must evenly divide ${CARD_SIZE}.`);
  }
  const factor = CARD_SIZE / tileSize;
  const area = factor * factor;
  const tile = new Uint8Array(tileSize * tileSize * 4);

  for (let ty = 0; ty < tileSize; ty += 1) {
    const sy0 = ty * factor;
    for (let tx = 0; tx < tileSize; tx += 1) {
      const sx0 = tx * factor;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let oy = 0; oy < factor; oy += 1) {
        const rowBase = ((sy0 + oy) * CARD_SIZE + sx0) * 4;
        for (let ox = 0; ox < factor; ox += 1) {
          const idx = rowBase + ox * 4;
          sr += cardRgba[idx]!;
          sg += cardRgba[idx + 1]!;
          sb += cardRgba[idx + 2]!;
        }
      }
      const dIdx = (ty * tileSize + tx) * 4;
      tile[dIdx] = Math.round(sr / area);
      tile[dIdx + 1] = Math.round(sg / area);
      tile[dIdx + 2] = Math.round(sb / area);
      tile[dIdx + 3] = 255;
    }
  }
  return tile;
}

export interface ContactSheetOptions {
  /** Tile width/height in px (must divide 1024; default 256). */
  readonly tileSize?: number;
  readonly spritesDir?: string;
  readonly spriteCache?: SpriteCache;
  /** Optional pre-downsampled tiles keyed by variant.key to avoid re-rendering. */
  readonly precomputedTiles?: ReadonlyMap<string, Uint8Array>;
  readonly compressionLevel?: number;
}

export interface ContactSheetResult {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
  readonly tileSize: number;
  readonly variantCount: number;
}

/**
 * Renders a 16-column (4 rarities x 4 mutations) x 12-row (12 species) contact
 * sheet covering all 192 creature NFT variants with group headers and row labels.
 */
export function renderContactSheet(options: ContactSheetOptions = {}): ContactSheetResult {
  const tileSize = options.tileSize ?? 256;
  if (CARD_SIZE % tileSize !== 0) {
    throw new Error(`Contact sheet tileSize (${tileSize}) must evenly divide ${CARD_SIZE}.`);
  }

  const colsPerRarity = MUTATIONS.length; // 4
  const totalCols = RARITIES.length * colsPerRarity; // 16
  const totalRows = SPECIES.length; // 12

  const outerPad = 36;
  const labelColW = 340;
  const headerH = 124;
  const cellGap = 8;
  const rarityGap = 24;

  const colX = (rarityId: number, mutationId: number): number => {
    const colIndex = rarityId * colsPerRarity + mutationId;
    return (
      outerPad +
      labelColW +
      colIndex * tileSize +
      colIndex * cellGap +
      rarityId * (rarityGap - cellGap)
    );
  };

  const rowY = (speciesId: number): number =>
    outerPad + headerH + speciesId * (tileSize + cellGap);

  const lastColRight = colX(RARITIES.length - 1, MUTATIONS.length - 1) + tileSize;
  const sheetW = lastColRight + outerPad;
  const sheetH = rowY(totalRows - 1) + tileSize + outerPad;

  const sheet = new Uint8Array(sheetW * sheetH * 4);
  fillRect(sheet, sheetW, sheetH, 0, 0, sheetW, sheetH, DEPOT.ink);

  // Top-left title block
  drawBitmapText(
    sheet,
    sheetW,
    sheetH,
    "SNATCHERS",
    outerPad,
    outerPad + 12,
    4,
    DEPOT.sodium.r,
    DEPOT.sodium.g,
    DEPOT.sodium.b,
  );
  drawBitmapText(
    sheet,
    sheetW,
    sheetH,
    "192 VARIANTS",
    outerPad,
    outerPad + 64,
    3,
    DEPOT.chalkMuted.r,
    DEPOT.chalkMuted.g,
    DEPOT.chalkMuted.b,
  );

  // Rarity group headers & mutation sub-headers
  for (const rarity of RARITIES) {
    const theme = RARITY_THEMES[rarity.id];
    const gx = colX(rarity.id, 0);
    const gw = colsPerRarity * tileSize + (colsPerRarity - 1) * cellGap;

    fillRect(sheet, sheetW, sheetH, gx, outerPad, gw, 54, DEPOT.panel);
    fillRect(sheet, sheetW, sheetH, gx, outerPad, gw, 8, theme.mainFrame);
    strokeRect(sheet, sheetW, sheetH, gx, outerPad, gw, 54, 2, theme.outerFrame);

    const rarityTitle = rarity.name.toUpperCase();
    const titleW = measureTextWidth(rarityTitle, 3);
    drawBitmapText(
      sheet,
      sheetW,
      sheetH,
      rarityTitle,
      gx + Math.floor((gw - titleW) / 2),
      outerPad + 18,
      3,
      DEPOT.chalk.r,
      DEPOT.chalk.g,
      DEPOT.chalk.b,
    );

    for (const mutation of MUTATIONS) {
      const mx = colX(rarity.id, mutation.id);
      const mutLabel = mutation.name.toUpperCase();
      const mw = measureTextWidth(mutLabel, 2);
      fillRect(sheet, sheetW, sheetH, mx, outerPad + 64, tileSize, 42, DEPOT.panel);
      drawBitmapText(
        sheet,
        sheetW,
        sheetH,
        mutLabel,
        mx + Math.floor((tileSize - mw) / 2),
        outerPad + 76,
        2,
        DEPOT.chalkMuted.r,
        DEPOT.chalkMuted.g,
        DEPOT.chalkMuted.b,
      );
    }
  }

  // Row labels (species 00..11)
  for (const species of SPECIES) {
    const ry = rowY(species.id);
    fillRect(sheet, sheetW, sheetH, outerPad, ry, labelColW - 16, tileSize, DEPOT.panel);
    strokeRect(sheet, sheetW, sheetH, outerPad, ry, labelColW - 16, tileSize, 2, DEPOT.yardLine);
    const code = `#${String(species.id).padStart(2, "0")}`;
    drawBitmapText(
      sheet,
      sheetW,
      sheetH,
      code,
      outerPad + 20,
      ry + Math.floor(tileSize / 2) - 42,
      3,
      DEPOT.sodium.r,
      DEPOT.sodium.g,
      DEPOT.sodium.b,
    );
    drawBitmapText(
      sheet,
      sheetW,
      sheetH,
      species.name.toUpperCase(),
      outerPad + 20,
      ry + Math.floor(tileSize / 2) + 4,
      2,
      DEPOT.chalk.r,
      DEPOT.chalk.g,
      DEPOT.chalk.b,
    );
  }

  // Blit all 192 tiles
  const spriteCache =
    options.spriteCache ??
    (options.spritesDir ? createSpriteCache(options.spritesDir) : DEFAULT_SPRITE_CACHE);

  for (const variant of ALL_VARIANTS) {
    let tile = options.precomputedTiles?.get(variant.key);
    if (!tile) {
      const frame = renderVariantRgba(variant, { spriteCache });
      tile = downsampleCardToTile(frame.rgba, tileSize);
    }
    const dx = colX(variant.rarityId, variant.mutationId);
    const dy = rowY(variant.speciesId);

    for (let y = 0; y < tileSize; y += 1) {
      const srcOff = y * tileSize * 4;
      const dstOff = ((dy + y) * sheetW + dx) * 4;
      sheet.set(tile.subarray(srcOff, srcOff + tileSize * 4), dstOff);
    }
  }

  const png = encodePng(sheetW, sheetH, sheet, {
    level: options.compressionLevel ?? 6,
  });

  return {
    png,
    width: sheetW,
    height: sheetH,
    tileSize,
    variantCount: totalCols * totalRows,
  };
}
