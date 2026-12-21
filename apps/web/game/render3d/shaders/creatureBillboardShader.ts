import * as THREE from "three";
import type { MutationId, RarityId } from "shared";
import {
  CREATURE_ALPHA_TEST,
  getMutationUniformParams,
  getRarityUniformParams,
  type AtlasUvRect,
} from "./creatureShaderConfig";

/**
 * Shared vertex shader for 3D camera-facing creature billboards.
 * Supports both single-mesh (`createCreatureVisual3D`) and instanced batch rendering
 * (`USE_CREATURE_INSTANCING`) from the exact same GLSL source.
 *
 * Uses a bottom-center pivot (`y in [0, 1]`) so squash-and-stretch and belt rock
 * stay grounded on pedestals and conveyor slats.
 */
export const CREATURE_BILLBOARD_VERTEX_SHADER = /* glsl */ `
uniform vec4 uAtlasRect;
uniform float uMutation;
uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uPhase;
uniform vec3 uScaleRoll;

#ifdef USE_CREATURE_INSTANCING
attribute vec4 aAtlasRect;
attribute float aMutation;
attribute vec3 aRimColor;
attribute float aRimStrength;
attribute float aPhase;
attribute vec3 aScaleRoll;
#endif

varying vec2 vLocalUv;
varying vec4 vAtlasRect;
varying float vMutation;
varying vec3 vRimColor;
varying float vRimStrength;
varying float vPhase;

void main() {
  vLocalUv = uv;

#ifdef USE_CREATURE_INSTANCING
  vAtlasRect = aAtlasRect;
  vMutation = uMutation >= 0.0 ? uMutation : aMutation;
  vRimColor = aRimColor;
  vRimStrength = aRimStrength;
  vPhase = aPhase;
  vec3 scaleRoll = aScaleRoll;
#else
  vAtlasRect = uAtlasRect;
  vMutation = uMutation;
  vRimColor = uRimColor;
  vRimStrength = uRimStrength;
  vPhase = uPhase;
  float worldScaleX = length(vec3(modelMatrix[0].xyz));
  float worldScaleY = length(vec3(modelMatrix[1].xyz));
  vec3 scaleRoll = vec3(uScaleRoll.x * worldScaleX, uScaleRoll.y * worldScaleY, uScaleRoll.z);
#endif

  vec4 localAnchor = vec4(0.0, 0.0, 0.0, 1.0);
#ifdef USE_INSTANCING
  localAnchor = instanceMatrix * localAnchor;
#endif
  vec4 mvAnchor = viewMatrix * modelMatrix * localAnchor;

  // Pivot around bottom-center (0, 0) in camera view plane
  vec2 offset = vec2(position.x * scaleRoll.x, position.y * scaleRoll.y);
  float c = cos(scaleRoll.z);
  float s = sin(scaleRoll.z);
  vec2 rotated = vec2(
    offset.x * c - offset.y * s,
    offset.x * s + offset.y * c
  );

  mvAnchor.xy += rotated;
  gl_Position = projectionMatrix * mvAnchor;
}
`;

/**
 * Shared fragment shader for all 4 creature mutations (none, gold, diamond, rainbow)
 * plus silhouette rarity rim glow and clean alpha-test depth sorting.
 *
 * All mutation ramps run in sRGB-equivalent space (matching the 2D Phaser shaders'
 * outline & catchlight thresholds) and convert back to linear before Three.js
 * tone mapping and output color space conversion.
 */
export const CREATURE_BILLBOARD_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uAtlas;
uniform float uTime;
uniform float uAlphaTest;
uniform float uReducedMotion;

varying vec2 vLocalUv;
varying vec4 vAtlasRect;
varying float vMutation;
varying vec3 vRimColor;
varying float vRimStrength;
varying float vPhase;

vec2 mapCellUv(vec2 localUv) {
  vec2 clamped = clamp(localUv, vec2(0.0), vec2(1.0));
  return vAtlasRect.xy + clamped * vAtlasRect.zw;
}

vec3 linearToSrgbApprox(vec3 lin) {
  return pow(max(lin, vec3(0.0)), vec3(1.0 / 2.2));
}

vec3 srgbToLinearApprox(vec3 srgb) {
  return pow(max(srgb, vec3(0.0)), vec3(2.2));
}

float facetHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 applyGoldMutation(vec3 baseSrgb, float animTime) {
  float luma = dot(baseSrgb, vec3(0.299, 0.587, 0.114));
  vec3 hsv = rgb2hsv(baseSrgb);

  // Preserve crisp dark vinyl-ink outlines and white eye catchlights
  float outlineMask = smoothstep(0.08, 0.24, luma);
  float whiteMask = smoothstep(0.86, 0.96, hsv.z) * (1.0 - smoothstep(0.06, 0.24, hsv.y));

  vec3 bronzeInk = vec3(0.15, 0.10, 0.04);
  vec3 deepGold = vec3(0.68, 0.42, 0.06);
  vec3 midGold = vec3(0.98, 0.77, 0.20);
  vec3 brightGold = vec3(1.00, 0.96, 0.72);

  vec3 goldRamp = mix(deepGold, midGold, smoothstep(0.15, 0.60, luma));
  goldRamp = mix(goldRamp, brightGold, smoothstep(0.58, 0.94, luma));

  // Keep a subtle whisper of original tonal nuance so distinct parts stay readable
  goldRamp = mix(goldRamp, baseSrgb * vec3(1.05, 0.88, 0.42), 0.14);

  // Moving diagonal metallic specular sweep in sprite-local UV space
  float sweepCoord = (vLocalUv.x * 1.45 - vLocalUv.y * 1.1) * 4.4 - animTime * 2.4 + vPhase;
  float band = sin(sweepCoord);
  float glint = pow(max(0.0, band), 9.0) * 0.48 * outlineMask;

  vec3 shaded = mix(bronzeInk, goldRamp, outlineMask);
  shaded = mix(shaded, vec3(1.0, 0.99, 0.93), whiteMask * 0.78);
  return clamp(shaded + vec3(1.0, 0.95, 0.72) * glint, 0.0, 1.0);
}

vec3 applyDiamondMutation(vec3 baseSrgb, float animTime) {
  // Triangular crystalline facet cells anchored to local sprite UV
  vec2 cellGrid = vLocalUv * 10.5;
  vec2 cell = floor(cellGrid);
  vec2 local = fract(cellGrid);
  float tri = step(local.x + local.y, 1.0);
  float facetId = facetHash(cell + vec2(tri * 13.7, tri * 7.3));

  // Subtle crystalline refraction-like UV offset inside the sprite cell
  float angle = facetId * 6.28318 + animTime * 0.45;
  vec2 refractOffset = vec2(cos(angle), sin(angle)) * 0.0085;
  vec4 refractedSample = texture2D(uAtlas, mapCellUv(vLocalUv + refractOffset));
  vec3 refractedSrgb = refractedSample.a > uAlphaTest
    ? linearToSrgbApprox(refractedSample.rgb)
    : baseSrgb;

  // Keep face outlines & eyes sharp by blending refraction mostly into body interiors
  float baseLuma = dot(baseSrgb, vec3(0.299, 0.587, 0.114));
  vec3 baseHsv = rgb2hsv(baseSrgb);
  float outlineMask = smoothstep(0.08, 0.25, baseLuma);
  float whiteMask = smoothstep(0.86, 0.96, baseHsv.z) * (1.0 - smoothstep(0.06, 0.24, baseHsv.y));

  vec3 blendedSrgb = mix(baseSrgb, refractedSrgb, outlineMask * 0.55);
  float luma = dot(blendedSrgb, vec3(0.299, 0.587, 0.114));

  float pulse = 0.5 + 0.5 * sin(animTime * 3.2 + facetId * 6.28318 + vPhase);
  float facetLight = mix(-0.13, 0.21, facetId) + pow(pulse, 6.0) * 0.32;

  vec3 sapphireInk = vec3(0.08, 0.14, 0.26);
  vec3 deepCrystal = vec3(0.22, 0.60, 0.88);
  vec3 iceCyan = vec3(0.60, 0.92, 1.00);
  vec3 pureDiamond = vec3(0.96, 0.99, 1.00);

  vec3 crystal = mix(deepCrystal, iceCyan, smoothstep(0.16, 0.64, luma));
  crystal = mix(crystal, pureDiamond, smoothstep(0.60, 0.94, luma));
  // Subtle original pigment echo keeps distinct features immediately recognisable
  crystal = mix(crystal, blendedSrgb * vec3(0.75, 0.95, 1.15), 0.14);

  vec3 prism = vec3(
    0.08 * sin(facetId * 12.0 + animTime * 1.8),
    0.04 * cos(facetId * 9.0 - animTime * 1.4),
    0.10 * sin(facetId * 15.0 + 2.0)
  );

  // Travelling sparkle glints across crystalline cells
  float wave = sin((vLocalUv.x * 5.2 + vLocalUv.y * 4.6) - animTime * 3.1 + vPhase);
  float sparkle = pow(max(0.0, wave), 13.0) * step(0.58, facetId) * 0.68;

  vec3 shaded = mix(sapphireInk, crystal + vec3(facetLight) + prism, outlineMask);
  shaded = mix(shaded, vec3(0.99, 1.0, 1.0), whiteMask * 0.82);
  return clamp(shaded + vec3(sparkle * outlineMask), 0.0, 1.0);
}

vec3 applyRainbowMutation(vec3 baseSrgb, float animTime) {
  vec3 hsv = rgb2hsv(baseSrgb);

  // Preserve dark outlines and white eye catchlights for unmistakable silhouettes
  float outlineMask = smoothstep(0.10, 0.28, hsv.z);
  float whiteMask = smoothstep(0.86, 0.96, hsv.z) * (1.0 - smoothstep(0.06, 0.24, hsv.y));

  float spatialWave = vLocalUv.x * 0.72 + vLocalUv.y * 0.44;
  float shiftedHue = fract(hsv.x * 0.32 + spatialWave - animTime * 0.36 + vPhase * 0.12);
  float boostedSat = clamp(max(hsv.y, 0.70), 0.0, 0.90);
  float boostedVal = clamp(mix(hsv.z, 0.95, 0.24), 0.0, 1.0);

  vec3 prismColor = hsv2rgb(vec3(shiftedHue, boostedSat, boostedVal));
  vec3 shaded = mix(baseSrgb, prismColor, outlineMask * (1.0 - whiteMask));

  float shimmer = 0.06 * (0.5 + 0.5 * sin(animTime * 4.4 + spatialWave * 6.28318 + vPhase));
  return clamp(shaded + vec3(shimmer * outlineMask), 0.0, 1.0);
}

float computeSilhouetteRimMask() {
  // Sample 6 radial points inside clamped cell UV to locate silhouette perimeter
  float r = 0.032;
  float minAlpha = 1.0;
  minAlpha = min(minAlpha, texture2D(uAtlas, mapCellUv(vLocalUv + vec2(r, 0.0))).a);
  minAlpha = min(minAlpha, texture2D(uAtlas, mapCellUv(vLocalUv + vec2(-r, 0.0))).a);
  minAlpha = min(minAlpha, texture2D(uAtlas, mapCellUv(vLocalUv + vec2(0.0, r))).a);
  minAlpha = min(minAlpha, texture2D(uAtlas, mapCellUv(vLocalUv + vec2(0.0, -r))).a);
  minAlpha = min(minAlpha, texture2D(uAtlas, mapCellUv(vLocalUv + vec2(r * 0.7, r * 0.7))).a);
  minAlpha = min(minAlpha, texture2D(uAtlas, mapCellUv(vLocalUv + vec2(-r * 0.7, r * 0.7))).a);
  return 1.0 - smoothstep(0.18, 0.82, minAlpha);
}

void main() {
  vec4 tex = texture2D(uAtlas, mapCellUv(vLocalUv));
  if (tex.a < uAlphaTest) {
    discard;
  }

  vec3 srgb = linearToSrgbApprox(tex.rgb);
  float animTime = uReducedMotion > 0.5 ? 0.0 : uTime;

  vec3 mutatedSrgb = srgb;
  if (vMutation > 2.5) {
    mutatedSrgb = applyRainbowMutation(srgb, animTime);
  } else if (vMutation > 1.5) {
    mutatedSrgb = applyDiamondMutation(srgb, animTime);
  } else if (vMutation > 0.5) {
    mutatedSrgb = applyGoldMutation(srgb, animTime);
  }

  // Rarity rim highlight along the creature's silhouette edge
  if (vRimStrength > 0.001) {
    float rimMask = computeSilhouetteRimMask();
    float pulse = uReducedMotion > 0.5
      ? 0.92
      : 0.82 + 0.18 * sin(uTime * 3.0 + vPhase);
    mutatedSrgb = clamp(
      mutatedSrgb + vRimColor * (rimMask * vRimStrength * 0.75 * pulse),
      0.0,
      1.0
    );
  }

  vec3 outLinear = srgbToLinearApprox(mutatedSrgb);
  gl_FragColor = vec4(outLinear, 1.0);

  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface CreatureBillboardMaterialOptions {
  readonly atlasTexture: THREE.Texture;
  readonly instanced?: boolean;
  readonly mutation?: MutationId;
  readonly rarity?: RarityId;
  readonly atlasRect?: AtlasUvRect;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly rollRad?: number;
  readonly phaseOffsetSec?: number;
  readonly reducedMotion?: boolean;
}

/**
 * Creates a unit billboard quad pivoted at bottom-center (`x in [-0.5, 0.5], y in [0, 1]`).
 * Expanding the bounding sphere prevents premature frustum culling on scaled billboards.
 */
export function createCreatureBillboardGeometry(): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.translate(0, 0.5, 0);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), 1.6);
  return geo;
}

/**
 * Builds the unified Three.js `ShaderMaterial` for creature billboards.
 * All single-mesh billboards share one compiled WebGL program (`snatchers-creature-billboard-single`);
 * instanced batches share one compiled program (`snatchers-creature-billboard-instanced`).
 */
export function createCreatureBillboardMaterial(
  options: CreatureBillboardMaterialOptions,
): THREE.ShaderMaterial {
  const instanced = Boolean(options.instanced);
  const mutParams = getMutationUniformParams(options.mutation ?? 0);
  const rarityParams = getRarityUniformParams(options.rarity ?? 0);
  const rect = options.atlasRect ?? { u0: 0, v0: 0, uSpan: 1, vSpan: 1 };

  const mat = new THREE.ShaderMaterial({
    vertexShader: CREATURE_BILLBOARD_VERTEX_SHADER,
    fragmentShader: CREATURE_BILLBOARD_FRAGMENT_SHADER,
    ...(instanced ? { defines: { USE_CREATURE_INSTANCING: 1 } } : {}),
    uniforms: {
      uAtlas: { value: options.atlasTexture },
      uTime: { value: 0 },
      uAlphaTest: { value: CREATURE_ALPHA_TEST },
      uReducedMotion: { value: options.reducedMotion ? 1.0 : 0.0 },
      uAtlasRect: { value: new THREE.Vector4(rect.u0, rect.v0, rect.uSpan, rect.vSpan) },
      // In instanced mode, -1 tells the shader to read per-instance `aMutation`
      uMutation: { value: instanced && options.mutation === undefined ? -1.0 : mutParams.uMutation },
      uRimColor: {
        value: new THREE.Vector3(
          rarityParams.rimColor.r,
          rarityParams.rimColor.g,
          rarityParams.rimColor.b,
        ),
      },
      uRimStrength: { value: rarityParams.rimStrength },
      uPhase: { value: options.phaseOffsetSec ?? 0 },
      uScaleRoll: {
        value: new THREE.Vector3(
          options.scaleX ?? 1,
          options.scaleY ?? 1,
          options.rollRad ?? 0,
        ),
      },
    },
    transparent: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });

  mat.customProgramCacheKey = () =>
    instanced ? "snatchers-creature-billboard-instanced" : "snatchers-creature-billboard-single";

  return mat;
}
