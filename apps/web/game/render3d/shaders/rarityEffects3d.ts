import * as THREE from "three";
import { createBeamTexture } from "../textures";

/**
 * Shared additive billboard glow shader placed slightly behind each Rare/Epic/Legendary
 * creature in view space (`mvAnchor.z -= 0.08`) so it creates a clean soft silhouette halo
 * without transparency sorting artifacts or washing out the creature's face.
 */
export const RARITY_AURA_VERTEX_SHADER = /* glsl */ `
uniform vec3 uAuraColor;
uniform float uAuraAlpha;
uniform float uAuraScale;
uniform float uPhase;

#ifdef USE_AURA_INSTANCING
attribute vec3 aAuraColor;
attribute float aAuraAlpha;
attribute float aAuraScale;
attribute float aPhase;
#endif

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vPhase;

void main() {
  vUv = uv;

#ifdef USE_AURA_INSTANCING
  vColor = aAuraColor;
  vAlpha = aAuraAlpha;
  vPhase = aPhase;
  float scale = aAuraScale;
#else
  vColor = uAuraColor;
  vAlpha = uAuraAlpha;
  vPhase = uPhase;
  float worldScale = length(vec3(modelMatrix[0].xyz));
  float scale = uAuraScale * worldScale;
#endif

  vec4 localAnchor = vec4(0.0, 0.0, 0.0, 1.0);
#ifdef USE_INSTANCING
  localAnchor = instanceMatrix * localAnchor;
#endif
  vec4 mvAnchor = viewMatrix * modelMatrix * localAnchor;

  // Offset slightly behind the opaque creature billboard in view space
  mvAnchor.z -= 0.08;
  mvAnchor.xy += position.xy * scale;
  gl_Position = projectionMatrix * mvAnchor;
}
`;

export const RARITY_AURA_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uReducedMotion;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vPhase;

void main() {
  if (vAlpha <= 0.001) {
    discard;
  }

  vec2 d = (vUv - vec2(0.5)) * 2.0;
  float dist = length(d);
  if (dist >= 1.0) {
    discard;
  }

  // Soft radial halo peaking softly around the creature perimeter
  float core = exp(-dist * dist * 2.65);
  float rimBand = exp(-pow((dist - 0.44) * 3.4, 2.0)) * 0.42;
  float edgeFade = 1.0 - smoothstep(0.74, 1.0, dist);
  float intensity = (core + rimBand) * edgeFade;

  float pulse = uReducedMotion > 0.5
    ? 0.92
    : 0.84 + 0.16 * sin(uTime * 2.6 + vPhase);

  float alpha = intensity * vAlpha * pulse;
  gl_FragColor = vec4(vColor * alpha, alpha);
}
`;

/**
 * Creates a centered unit plane (`[-0.5, 0.5]`) for additive rarity aura halos.
 */
export function createRarityAuraGeometry(): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2.0);
  return geo;
}

export function createRarityAuraMaterial(options?: {
  readonly instanced?: boolean;
  readonly colorHex?: number;
  readonly alpha?: number;
  readonly scale?: number;
  readonly phaseOffsetSec?: number;
  readonly reducedMotion?: boolean;
}): THREE.ShaderMaterial {
  const instanced = Boolean(options?.instanced);
  const color = new THREE.Color(options?.colorHex ?? 0x38bdf8);

  const mat = new THREE.ShaderMaterial({
    vertexShader: RARITY_AURA_VERTEX_SHADER,
    fragmentShader: RARITY_AURA_FRAGMENT_SHADER,
    ...(instanced ? { defines: { USE_AURA_INSTANCING: 1 } } : {}),
    uniforms: {
      uTime: { value: 0 },
      uReducedMotion: { value: options?.reducedMotion ? 1.0 : 0.0 },
      uAuraColor: { value: new THREE.Vector3(color.r, color.g, color.b) },
      uAuraAlpha: { value: options?.alpha ?? 0 },
      uAuraScale: { value: options?.scale ?? 1.5 },
      uPhase: { value: options?.phaseOffsetSec ?? 0 },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
  });

  mat.customProgramCacheKey = () =>
    instanced ? "snatchers-rarity-aura-instanced" : "snatchers-rarity-aura-single";

  return mat;
}

/**
 * Reusable ground pedestal ring geometry (`y = 0`, flat in XZ plane).
 */
export function createRarityRingGeometry(): THREE.RingGeometry {
  const geo = new THREE.RingGeometry(0.38, 0.56, 24);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

/**
 * Reusable additive vertical light beam geometry for Legendary creatures.
 * Bottom sits cleanly at `y = 0` so scaling height never detaches the beam from the floor.
 */
export function createLegendaryBeamGeometry(compact = false): THREE.CylinderGeometry {
  const height = compact ? 3.2 : 5.6;
  const topRadius = compact ? 0.26 : 0.36;
  const bottomRadius = compact ? 0.44 : 0.58;
  const geo = new THREE.CylinderGeometry(topRadius, bottomRadius, height, 16, 1, true);
  geo.translate(0, height / 2, 0);
  return geo;
}

/**
 * Reusable additive vertical light beam material backed by the existing procedural beam texture.
 */
export function createLegendaryBeamMaterial(
  beamTexture?: THREE.Texture,
  opacity = 0.62,
): {
  readonly material: THREE.MeshBasicMaterial;
  readonly ownedTexture: THREE.Texture | null;
} {
  const ownedTexture = beamTexture ? null : createBeamTexture();
  const map = beamTexture ?? ownedTexture!;
  const material = new THREE.MeshBasicMaterial({
    map,
    color: 0xffd24c,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    // Render BackSide so the beam rises cleanly behind and above the opaque
    // billboard without painting an additive veil across the creature's face.
    side: THREE.BackSide,
    depthWrite: false,
  });
  return { material, ownedTexture };
}
